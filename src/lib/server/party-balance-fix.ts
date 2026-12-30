import { ensurePartyBalanceFixTables } from "../../../desktop/feature-schema.mjs";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asNum, asStr } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";
import { postJournalEntry } from "@/lib/journal";
import { money } from "@/lib/money";
import { fixAmount, openingBalanceLines, openingJournalAllowed, OPENING_ALREADY_MATCHES, validDate, type PartyFixAction, type PartySide } from "@/lib/party-balance-fix";
import { SOURCE_DOCS } from "@/lib/party-attribution";
import type { Sql } from "@/lib/db";

const TABLE: Record<PartySide, { table: "customers" | "suppliers"; module: "customers" | "vendors"; code: string }> = {
  customer: { table: "customers", module: "customers", code: "customer_code" },
  supplier: { table: "suppliers", module: "vendors", code: "supplier_code" },
};
const LIVE = "coalesce(v.reversed_by,'') = '' and coalesce(v.reversal_of,'') = '' and coalesce(v.voucher_type,'') not in ('REVERSAL','PAYROLL_REV') and coalesce(v.status,'') not in ('REVERSED','VOID','CANCELLED')";

function side(v: unknown): PartySide {
  if (v === "customer" || v === "supplier") return v;
  throw new Error("Choose a customer or vendor.");
}

async function partyState(sql: Sql, s: PartySide, id: string) {
  const t = TABLE[s];
  const rows = await sql.query<Record<string, unknown>>(`select id, name, ${t.code} as code, balance from ${t.table} where id = $1`, [id]);
  if (!rows[0]) throw new Error("This party was not found. Run the check again.");
  const tagged = await sql.query<{ net: unknown }>(
    `select coalesce(sum(l.debit - l.credit), 0) as net from voucher_lines l join vouchers v on v.id = l.voucher_id where l.party_type = $1 and l.party_id = $2 and ${LIVE}`,
    [s, id],
  );
  const net = asNum(tagged[0]?.net);
  // Untagged AR/AP lines of document journals belong to the source document's party (same rule as the auditor).
  let docNet = 0;
  for (const spec of SOURCE_DOCS.filter((d) => d.side === s)) {
    // Check first: a failed statement would abort the surrounding transaction.
    const exists = await sql.query<{ ok: unknown }>("select to_regclass($1) is not null as ok", [spec.table]).catch(() => []);
    if (!exists[0]?.ok) continue;
    try {
      const r = await sql.query<{ net: unknown }>(
        `select coalesce(sum(l.debit - l.credit), 0) as net from voucher_lines l join vouchers v on v.id = l.voucher_id join ${spec.table} d on d.id::text = v.source_id
         where coalesce(l.party_id, '') = '' and l.account_code = $1 and v.source_type = any($2::text[]) and d.${spec.field}::text = $3 and ${LIVE}`,
        [spec.code, spec.sourceTypes, id],
      );
      docNet += asNum(r[0]?.net);
    } catch {
      /* books without this document table attribute nothing from it */
    }
  }
  const sign = s === "customer" ? 1 : -1;
  const taggedBal = money(sign * net), documented = money(sign * docNet);
  return { id, name: asStr(rows[0].name), code: asStr(rows[0].code), stored: money(asNum(rows[0].balance)), tagged: taggedBal, documented, journal: money(taggedBal + documented) };
}

/** Earliest live journal date, else the company financial year start, else today. */
export async function defaultDate(sql: Sql) {
  const first = await sql.query<{ d: unknown }>(`select min(v.voucher_date)::text as d from vouchers v where ${LIVE}`).catch(() => []);
  if (first[0]?.d) return asStr(first[0].d).slice(0, 10);
  const fy = await sql.query<{ fy_start: unknown }>("select fy_start from settings where id = 'company'").catch(() => []);
  const s = asStr(fy[0]?.fy_start);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : new Date().toISOString().slice(0, 10);
}

/** A date inside a filed (not voided) tax return period is closed. */
export async function assertOpenPeriod(sql: Sql, date: string) {
  let rows: { reference: unknown; from_date: unknown; to_date: unknown }[];
  try {
    rows = await sql.query("select reference, from_date::text as from_date, to_date::text as to_date from tax_return_settlements where voided_at is null and $1::date between from_date and to_date limit 1", [date]);
  } catch {
    return; // books without tax return records have no closed periods
  }
  if (rows[0]) throw new Error(`The period ${asStr(rows[0].from_date)} to ${asStr(rows[0].to_date)} is closed (tax return ${asStr(rows[0].reference)} filed). Choose a date in an open period. Nothing was changed.`);
}


export const partyBalanceFixInfo = createServerFn({ method: "GET", name: "party-balance-fix.partyBalanceFixInfo" })
  .middleware([authMiddleware])
  .validator((d: { side: PartySide; partyId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const s = side(data.side);
    await requireModule(sql, context.userId, "logs", "view");
    await requireModule(sql, context.userId, TABLE[s].module, "view");
    const state = await partyState(sql, s, String(data.partyId || ""));
    return { ...state, side: s, difference: money(state.stored - state.journal), postAllowed: openingJournalAllowed(state.stored, state.journal), date: await defaultDate(sql) };
  });

export const fixPartyBalance = createServerFn({ method: "POST", name: "party-balance-fix.fixPartyBalance" })
  .middleware([authMiddleware])
  .validator((d: { key: string; side: PartySide; partyId: string; action: PartyFixAction; amount: number; date?: string; reason?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const s = side(data.side);
    const key = String(data.key || "").trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new Error("This request has no valid idempotency key. Nothing was changed.");
    const action: PartyFixAction = data.action === "clear" ? "clear" : data.action === "post" ? "post" : (() => { throw new Error("Choose post or clear."); })();
    await requireModule(sql, context.userId, "logs", "view");
    const staff = await requireModule(sql, context.userId, TABLE[s].module, "edit");
    if (action === "post") await requireModule(sql, context.userId, "journals", "add");
    else if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Only Admin or SuperAdmin can clear a stored balance. Nothing was changed.");
    const amount = fixAmount(data.amount);
    const reason = String(data.reason || "").trim();
    if (action === "clear" && reason.length < 3) throw new Error("Enter a reason for clearing the stored balance. Nothing was changed.");
    const date = action === "post" ? validDate(data.date) : "";
    if (date && date > new Date().toISOString().slice(0, 10)) throw new Error("Choose a date no later than today.");
    if (date) await assertOpenPeriod(sql, date);
    await ensurePartyBalanceFixTables(sql);
    return withTx(sql, async () => {
      const done = await sql.query<Record<string, unknown>>("select * from party_balance_fixes where id = $1", [key]);
      if (done[0]) {
        if (asStr(done[0].party_id) !== String(data.partyId) || asStr(done[0].action) !== action) throw new Error("This idempotency key was used for another change. Nothing was changed.");
        return { replayed: true, action, journalId: asStr(done[0].journal_id), newBalance: asNum(done[0].new_balance) };
      }
      const t = TABLE[s];
      const before = await partyState(sql, s, String(data.partyId || ""));
      let journalId = "", entryNo = 0, newBalance = before.stored;
      if (action === "post") {
        if (!openingJournalAllowed(before.stored, before.journal)) throw new Error(OPENING_ALREADY_MATCHES);
        const lines = openingBalanceLines(s, { id: before.id, name: before.name }, amount);
        const posted = await postJournalEntry(sql, { date, voucherType: "JOURNAL", refNo: `OB-${before.code || before.id}`, narration: `Opening balance - ${before.name} (Auditor party balance fix)`, sourceType: "Manual", createdBy: context.userId, lines });
        journalId = posted.id; entryNo = posted.entryNo;
        // Posting moves the stored balance too; the stored balance is the one being matched, so keep it as it was.
        await sql.query(`update ${t.table} set balance = $1 where id = $2`, [before.stored, before.id]);
      } else {
        newBalance = money(before.stored - amount);
        await sql.query(`update ${t.table} set balance = $1 where id = $2`, [newBalance, before.id]);
      }
      await sql.query(
        "insert into party_balance_fixes (id, party_type, party_id, action, amount, fix_date, journal_id, reason, old_balance, new_balance, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [key, s, before.id, action, amount, date || null, journalId || null, reason || null, before.stored, newBalance, context.userId],
      );
      await writeAudit(sql, staff, {
        action: action === "post" ? "PARTY_OPENING_BALANCE_POSTED" : "PARTY_STORED_BALANCE_CLEARED",
        entityType: s === "customer" ? "Customer" : "Vendor",
        entityId: before.id,
        entityNo: before.code || before.name,
        amount,
        notes: action === "post" ? `Auditor fix: opening balance journal ${entryNo} dated ${date}; journal ${before.journal} -> ${money(before.journal + amount)}.` : `Auditor fix: stored balance ${before.stored} -> ${newBalance}. Reason: ${reason}`,
        oldData: { stored: before.stored, tagged: before.tagged, journal: before.journal },
        newData: { stored: newBalance, journalId },
      });
      return { replayed: false, action, journalId, entryNo, newBalance };
    });
  });
