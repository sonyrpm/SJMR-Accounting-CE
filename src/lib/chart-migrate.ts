import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { renameDecision, reportGroupFor } from "@/lib/chart-setup";
import { packSeed } from "@/lib/tax/seed";
import { knownAccountKind } from "@/lib/account-kind";

/** The tax regime saved in the books; empty (old books, or the column is not there yet) is the default regime. */
async function savedRegime(sql: Sql) {
  try {
    const rows = await sql.query<{ tax_regime: string | null }>("select tax_regime from settings where id = 'company'");
    return String(rows[0]?.tax_regime || "");
  } catch {
    return "";
  }
}

export async function ensureChartAccounts(sql: Sql) {
  // The renames, added accounts and descriptions belong to the company's own country. A regime this version has no seed
  // for gets none of them (it never receives another country's accounts).
  const seed = packSeed(await savedRegime(sql));
  await sql.query("alter table accounts add column if not exists report_group text");
  await sql.query("alter table accounts add column if not exists description text");
  await sql.query("alter table accounts add column if not exists asset_ref text");
  await sql.query("alter table accounts add column if not exists fa_qty double precision");
  await sql.query("alter table accounts add column if not exists fa_rate double precision");
  await sql.query("alter table accounts add column if not exists fa_asof date");
  const rows = await sql.query<{ code: string; name: string; type: string; report_group: string | null; description: string | null }>(
    "select code, name, type, report_group, description from accounts",
  );
  const used = new Set(rows.map((row) => row.code));
  const names = new Set(rows.map((row) => row.name.trim().toLowerCase()));
  for (const rule of seed?.renames ?? []) {
    const row = rows.find((item) => item.code === rule.code);
    if (!row) continue;
    if (renameDecision(row.name, rule.from, rule.to) !== "rename") continue;
    await sql.query("update accounts set name = $1, updated_at = now() where code = $2 and lower(btrim(name)) = $3", [rule.to, rule.code, rule.from]);
    names.delete(rule.from);
    names.add(rule.to.toLowerCase());
  }
  for (const add of seed?.added ?? []) {
    if (names.has(add.name.toLowerCase())) continue;
    const preferred = add.preferred.find((code) => !used.has(code));
    if (!preferred) continue;
    await sql.query(
      `insert into accounts (id, code, name, type, is_system, is_active, report_group)
       values ($1,$2,$3,$4,false,true,$5)`,
      [nid(), preferred, add.name, add.type, add.group],
    );
    used.add(preferred);
    names.add(add.name.toLowerCase());
  }
  const fresh = await sql.query<{ code: string; type: string; report_group: string | null }>("select code, type, report_group from accounts");
  for (const row of fresh) {
    if (String(row.report_group || "").trim()) continue;
    await sql.query("update accounts set report_group = $1 where code = $2 and coalesce(report_group, '') = ''", [reportGroupFor(row.code, row.type, seed?.reportGroups), row.code]);
  }
  for (const [code, text] of Object.entries(seed?.descriptions ?? {})) {
    await sql.query("update accounts set description = $1 where code = $2 and coalesce(description, '') = ''", [text, code]);
  }
  await sql.query("alter table accounts add column if not exists account_kind text");
  await sql.query("alter table accounts add column if not exists bank_name text");
  await sql.query("alter table accounts add column if not exists bank_no text");
  await sql.query("alter table accounts add column if not exists bank_iban text");
  await sql.query("alter table accounts add column if not exists bank_swift text");
  const classified = await sql.query<{ code: string; type: string; account_kind: string | null }>(
    "select code, type, account_kind from accounts",
  );
  for (const row of classified) {
    if (String(row.account_kind || "").trim()) continue;
    const kind = knownAccountKind(row.code, row.type);
    if (!kind) continue;
    if (kind === "heading") {
      const usedLines = await sql.query<{ n: number }>("select count(*)::int as n from voucher_lines where account_code = $1", [row.code]);
      if (Number(usedLines[0]?.n || 0) > 0) continue;
    }
    await sql.query("update accounts set account_kind = $1 where code = $2 and coalesce(account_kind, '') = ''", [kind, row.code]);
  }
}

export async function repairMispostedAssetJournal(sql: Sql) {
  const asset = await sql.query<{ id: string; code: string; name: string }>(
    "select id, code, name from accounts where code = '4003' and upper(type) = 'ASSET' limit 1",
  );
  if (!asset[0]) return;
  const lines = await sql.query<{ id: string; party_id: string | null; debit: number; credit: number }>(
    `select l.id, l.party_id, l.debit, l.credit
     from voucher_lines l
     join vouchers v on v.id = l.voucher_id
     where v.source_type = 'vyb migration'
       and l.account_code = '2000'
       and coalesce(v.narration, '') ilike '%printer%'`,
  );
  for (const line of lines) {
    await sql.query(
      `update voucher_lines
       set account_id = $1, account_code = $2, account_name = $3,
           party_type = null, party_id = null, party_name = null, narration = $4
       where id = $5 and account_code = '2000'`,
      [asset[0].id, asset[0].code, asset[0].name, asset[0].name, line.id],
    );
    const net = Number(line.debit || 0) - Number(line.credit || 0);
    if (line.party_id && net > 0.004) {
      await sql.query(
        "update customers set balance = balance - $1 where id = $2 and coalesce(balance, 0) + 0.02 >= $1",
        [net, line.party_id],
      );
    }
  }
}
