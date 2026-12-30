import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { nextAccountCode } from "@/lib/account-kind";
import { money, num } from "@/lib/money";
import {
  DEPRECIATION_EXPENSE,
  FA_DEP_SOURCE,
  FA_OPEN_SOURCE,
  FA_RECLASS_SOURCE,
  OPENING_EQUITY,
  assertDepreciation,
  assertOpeningPair,
  assertResidual,
  depreciationJournalLines,
  depreciationSourceId,
  isIsoDate,
  netBookValue,
  openingJournalLines,
  openingSourceId,
  reclassJournalLines,
  reclassSourceId,
} from "@/lib/fixed-asset-math";

export {
  DEPRECIATION_EXPENSE,
  FA_DEP_SOURCE,
  FA_OPEN_SOURCE,
  OPENING_EQUITY,
  assertDepreciation,
  assertOpeningPair,
  assertResidual,
  isIsoDate,
  netBookValue,
  openingSourceId,
};

export async function ensureFixedAssetColumns(sql: Sql) {
  await sql.query("alter table accounts add column if not exists account_kind text");
  await sql.query("alter table accounts add column if not exists report_group text");
  await sql.query("alter table accounts add column if not exists asset_ref text");
  await sql.query("alter table accounts add column if not exists fa_qty double precision");
  await sql.query("alter table accounts add column if not exists fa_rate double precision");
  await sql.query("alter table accounts add column if not exists fa_asof date");
  await sql.query("alter table accounts add column if not exists parent_id text");
  await sql.query("alter table accounts add column if not exists contra_account_id text");
  await sql.query("alter table accounts add column if not exists fa_residual double precision default 0");
  await sql.query(
    `create table if not exists asset_dep_conversions (
      id text primary key,
      original_voucher_id text not null,
      original_line_id text not null default '',
      asset_id text not null default '',
      amount double precision not null default 0,
      reclass_voucher_id text not null default '',
      status text not null default '',
      created_at timestamptz default now()
    )`,
  );
  await sql.query(
    "create unique index if not exists asset_dep_conversions_live on asset_dep_conversions (original_voucher_id) where status = 'posted'",
  );
}

async function queryEither<T>(sql: Sql, primary: string, fallback: string, params: unknown[]) {
  const name = "fa_lookup";
  try {
    await sql.query(`savepoint ${name}`);
  } catch {
    return sql.query<T>(fallback, params);
  }
  try {
    const rows = await sql.query<T>(primary, params);
    await sql.query(`release savepoint ${name}`);
    return rows;
  } catch {
    try {
      await sql.query(`rollback to savepoint ${name}`);
      await sql.query(`release savepoint ${name}`);
    } catch {
      /* the lookup must not abort the asset save */
    }
    return sql.query<T>(fallback, params);
  }
}

const LIVE_BALANCE_ERROR = "Depreciation was not posted. The live ledger could not be read.";

async function journalApi() {
  return import("@/lib/journal");
}

export async function assetBookValue(sql: Sql, code: string, asOf = "") {
  const { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL } = await journalApi();
  await ensureLiveVoucherColumns(sql);
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(asOf);
  try {
    const rows = await sql.query<{ bal: number }>(
      `select coalesce(sum(l.debit),0) - coalesce(sum(l.credit),0) as bal
       from voucher_lines l
       join vouchers v on v.id = l.voucher_id
       where l.account_code = $1
         and ${LIVE_VOUCHER_SQL}
         ${dated ? "and v.voucher_date <= $2::date" : ""}`,
      dated ? [code, asOf] : [code],
    );
    return money(rows[0]?.bal);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "";
    throw new Error(detail ? `${LIVE_BALANCE_ERROR} ${detail}` : LIVE_BALANCE_ERROR, { cause: err });
  }
}

type AssetRow = {
  id: string;
  code: string;
  name: string;
  account_kind: string | null;
  is_active: boolean | null;
  contra_account_id: string | null;
  fa_residual: number | null;
};

async function readAsset(sql: Sql, accountId: string) {
  const rows = await sql.query<AssetRow>(
    `select id, code, name, account_kind, is_active, contra_account_id, fa_residual
     from accounts where id = $1`,
    [accountId],
  );
  return rows[0] || null;
}

async function ensureContra(sql: Sql, asset: AssetRow) {
  if (asset.contra_account_id) {
    const rows = await sql.query<{ id: string; code: string; type: string; account_kind: string | null; is_active: boolean | null }>(
      "select id, code, type, account_kind, is_active from accounts where id = $1",
      [asset.contra_account_id],
    );
    const contra = rows[0];
    if (!contra) throw new Error("The linked accumulated depreciation account is missing. Depreciation was not posted.");
    if (contra.id === asset.id) throw new Error("An asset cannot be its own accumulated depreciation account.");
    if (String(contra.type) !== "ASSET" || String(contra.account_kind || "") !== "accum-dep") {
      throw new Error("Accumulated depreciation must be an asset contra account. Depreciation was not posted.");
    }
    if (contra.is_active === false) throw new Error("The accumulated depreciation account is inactive. Depreciation was not posted.");
    const shared = await sql.query<{ n: number }>(
      "select count(*)::int as n from accounts where contra_account_id = $1 and id <> $2",
      [contra.id, asset.id],
    );
    if (num(shared[0]?.n) > 0) throw new Error("That accumulated depreciation account is already linked to another asset. It was not used.");
    if (contra.code === "4004") throw new Error("Account 4004 is the shared legacy contra. A dedicated accumulated depreciation account is required.");
    return contra;
  }
  const used = await sql.query<{ code: string }>("select code from accounts");
  const code = nextAccountCode("accum-dep", used.map((row) => String(row.code || "")));
  if (!code) throw new Error("No accumulated depreciation code is free. Depreciation was not posted.");
  const id = nid();
  await sql.query(
    `insert into accounts (id, code, name, type, is_system, is_active, account_kind, report_group)
     values ($1,$2,$3,'ASSET',false,true,'accum-dep','asset.fixed')`,
    [id, code, `Accumulated depreciation — ${asset.name}`],
  );
  const claimed = await sql.query<{ id: string }>(
    "update accounts set contra_account_id = $1 where id = $2 and coalesce(contra_account_id, '') = '' returning id",
    [id, asset.id],
  );
  if (!claimed[0]) {
    await sql.query("delete from accounts where id = $1", [id]);
    throw new Error("The accumulated depreciation link changed. Depreciation was not posted.");
  }
  return { id, code, type: "ASSET", account_kind: "accum-dep", is_active: true };
}

async function expenseAccount(sql: Sql, code: string) {
  const rows = await sql.query<{ code: string; type: string; is_active: boolean | null }>(
    "select code, type, is_active from accounts where code = $1",
    [code],
  );
  const row = rows[0];
  if (!row || String(row.type) !== "EXPENSE" || row.is_active === false) {
    throw new Error("Depreciation expense account 11013 is missing or is not an active expense. Nothing was posted.");
  }
  return row.code;
}

async function lowestBookFrom(sql: Sql, assetCode: string, contraCode: string, date: string) {
  const { LIVE_VOUCHER_SQL } = await journalApi();
  const rows = await sql.query<{ voucher_date: string; account_code: string; debit: number; credit: number }>(
    `select v.voucher_date::text as voucher_date, l.account_code, l.debit, l.credit
     from voucher_lines l
     join vouchers v on v.id = l.voucher_id
     where l.account_code in ($1, $2) and ${LIVE_VOUCHER_SQL}
     order by v.voucher_date, v.entry_no, l.id`,
    [assetCode, contraCode],
  );
  let cost = 0;
  let contra = 0;
  let current = "";
  let lowest = Number.POSITIVE_INFINITY;
  let saw = false;
  const snap = (when: string) => {
    if (when < date) return;
    saw = true;
    lowest = Math.min(lowest, netBookValue(cost, contra));
  };
  for (const row of rows) {
    const when = String(row.voucher_date || "").slice(0, 10);
    if (current && when !== current) snap(current);
    current = when;
    if (row.account_code === assetCode) cost += num(row.debit) - num(row.credit);
    else contra += num(row.debit) - num(row.credit);
  }
  if (current) snap(current);
  if (!saw) lowest = netBookValue(cost, contra);
  return money(lowest);
}

async function liveBySource(sql: Sql, sourceType: string, sourceId: string) {
  const { LIVE_VOUCHER_SQL } = await journalApi();
  const rows = await sql.query<{ id: string; entry_no: number }>(
    `select v.id, v.entry_no from vouchers v
     where v.source_type = $1 and v.source_id = $2 and ${LIVE_VOUCHER_SQL}
     limit 1`,
    [sourceType, sourceId],
  );
  return rows[0] || null;
}

export async function postFixedAssetOpening(
  sql: Sql,
  opts: { accountId: string; code: string; name: string; date: string; qty: number; rate: number; createdBy?: string | null },
) {
  const pair = assertOpeningPair(opts.qty, opts.rate);
  if (pair.amount <= 0.005) return { posted: false as const, amount: 0, entryNo: 0, voucherId: "" };
  if (!isIsoDate(opts.date)) throw new Error("Choose the opening date.");
  const sourceId = openingSourceId(opts.accountId);
  const prior = await queryEither<{ id: string }>(
    sql,
    `select id from vouchers
     where source_type = $1 and source_id = $2
       and coalesce(reversal_of, '') = ''
       and coalesce(voucher_type, '') not in ('REVERSAL', 'PAYROLL_REV')
     limit 1`,
    "select id from vouchers where source_type = $1 and source_id = $2 limit 1",
    [FA_OPEN_SOURCE, sourceId],
  );
  if (prior[0]) throw new Error("The opening journal is already posted. It was not posted again.");
  const lines = await sql.query<{ n: number }>("select count(*)::int as n from voucher_lines where account_code = $1", [opts.code]);
  if (num(lines[0]?.n) > 0) {
    throw new Error("This asset already has ledger entries. The opening journal was not posted.");
  }
  const { postJournalEntry } = await journalApi();
  const posted = await postJournalEntry(sql, {
    date: opts.date,
    voucherType: "JOURNAL",
    narration: `Fixed asset opening — ${opts.name}`,
    sourceType: FA_OPEN_SOURCE,
    sourceId,
    createdBy: opts.createdBy || null,
    lines: openingJournalLines(opts.code, opts.name, pair.qty, pair.rate).map((line) => ({
      code: line.code,
      debit: line.debit,
      credit: line.credit,
      narration: line.narration,
    })),
  });
  return { posted: true as const, amount: pair.amount, entryNo: posted.entryNo, voucherId: posted.id };
}

export async function postFixedAssetDepreciation(
  sql: Sql,
  opts: {
    accountId: string;
    code: string;
    name: string;
    date: string;
    amount: number;
    createdBy?: string | null;
    requestId?: string | null;
    expenseCode?: string | null;
  },
) {
  if (!isIsoDate(opts.date)) throw new Error("Choose the depreciation date.");
  const { ensureLiveVoucherColumns } = await journalApi();
  await ensureFixedAssetColumns(sql);
  await ensureLiveVoucherColumns(sql);
  const asset = await readAsset(sql, opts.accountId);
  if (!asset) throw new Error("Account not found");
  if (String(asset.account_kind || "") !== "fixed-asset") throw new Error("Depreciation is only for a fixed asset.");
  if (asset.is_active === false) throw new Error("This asset is inactive. Depreciation was not posted.");
  const requestId = String(opts.requestId || "").trim();
  if (requestId) {
    const prior = await liveBySource(sql, FA_DEP_SOURCE, depreciationSourceId(asset.id, requestId));
    if (prior) {
      const book = await assetBookValue(sql, asset.code);
      const contra = asset.contra_account_id
        ? await sql.query<{ code: string }>("select code from accounts where id = $1", [asset.contra_account_id])
        : [];
      const contraBal = contra[0] ? await assetBookValue(sql, contra[0].code) : 0;
      return {
        entryNo: num(prior.entry_no),
        voucherId: prior.id,
        amount: money(opts.amount),
        newValue: netBookValue(book, contraBal),
        repeated: true as const,
        contraCode: contra[0]?.code || "",
      };
    }
  }
  const contra = await ensureContra(sql, asset);
  const expense = await expenseAccount(sql, String(opts.expenseCode || DEPRECIATION_EXPENSE).trim() || DEPRECIATION_EXPENSE);
  const cost = await assetBookValue(sql, asset.code, opts.date);
  const contraBal = await assetBookValue(sql, contra.code, opts.date);
  const book = netBookValue(cost, contraBal);
  const residual = assertResidual(asset.fa_residual || 0);
  const dep = assertDepreciation(book, opts.amount, residual);
  const lowest = await lowestBookFrom(sql, asset.code, contra.code, opts.date);
  if (money(lowest - dep.amount) + 0.009 < residual) {
    throw new Error("A later balance would go below the residual value. The depreciation was not posted.");
  }
  const { postJournalEntry } = await journalApi();
  const posted = await postJournalEntry(sql, {
    date: opts.date,
    voucherType: "JOURNAL",
    narration: `Depreciation — ${asset.name}`,
    sourceType: FA_DEP_SOURCE,
    sourceId: depreciationSourceId(asset.id, requestId || nid()),
    createdBy: opts.createdBy || null,
    lines: depreciationJournalLines({
      expenseCode: expense,
      contraCode: contra.code,
      name: asset.name,
      netBookValue: book,
      amount: dep.amount,
      residual,
    }).map((line) => ({
      code: line.code,
      debit: line.debit,
      credit: line.credit,
      narration: line.narration,
    })),
  });
  return { entryNo: posted.entryNo, voucherId: posted.id, amount: dep.amount, newValue: dep.newValue, repeated: false as const, contraCode: contra.code };
}

export type ReclassRow = {
  voucherId: string;
  lineId: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  date: string;
  amount: number;
  contraCode: string;
  status: "eligible" | "already";
};

export async function previewDirectDepreciationReclass(sql: Sql): Promise<{ rows: ReclassRow[]; unresolved: string[] }> {
  const { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL } = await journalApi();
  await ensureFixedAssetColumns(sql);
  await ensureLiveVoucherColumns(sql);
  const lines = await sql.query<{ voucher_id: string; line_id: string; voucher_date: string; account_code: string; credit: number }>(
    `select v.id as voucher_id, l.id as line_id, v.voucher_date::text as voucher_date, l.account_code, l.credit
     from vouchers v
     join voucher_lines l on l.voucher_id = v.id
     where v.source_type = $1 and l.credit > 0.009 and ${LIVE_VOUCHER_SQL}
     order by v.voucher_date, v.entry_no, l.id`,
    [FA_DEP_SOURCE],
  );
  const assets = await sql.query<AssetRow>(
    "select id, code, name, account_kind, is_active, contra_account_id, fa_residual from accounts where account_kind = 'fixed-asset'",
  );
  const byCode = new Map(assets.map((row) => [row.code, row]));
  const done = await sql.query<{ original_voucher_id: string }>(
    "select original_voucher_id from asset_dep_conversions where status = 'posted'",
  );
  const posted = new Set(done.map((row) => row.original_voucher_id));
  const rows: ReclassRow[] = [];
  const unresolved: string[] = [];
  for (const line of lines) {
    const asset = byCode.get(line.account_code);
    if (!asset) {
      unresolved.push(`${line.voucher_id} credits ${line.account_code}, which is not an individual asset cost ledger.`);
      continue;
    }
    let contraCode = "";
    if (asset.contra_account_id) {
      const contra = await sql.query<{ code: string }>("select code from accounts where id = $1", [asset.contra_account_id]);
      contraCode = contra[0]?.code || "";
    }
    const already = posted.has(line.voucher_id) || Boolean(await liveBySource(sql, FA_RECLASS_SOURCE, reclassSourceId(line.voucher_id)));
    rows.push({
      voucherId: line.voucher_id,
      lineId: line.line_id,
      assetId: asset.id,
      assetCode: asset.code,
      assetName: asset.name,
      date: String(line.voucher_date || "").slice(0, 10),
      amount: money(line.credit),
      contraCode,
      status: already ? "already" : "eligible",
    });
  }
  return { rows, unresolved };
}

export async function applyDirectDepreciationReclass(
  sql: Sql,
  opts: { confirm: string; createdBy?: string | null },
) {
  if (opts.confirm !== "APPLY REVIEWED RECLASS") {
    throw new Error("Reclassification was not applied. Review the dry run and confirm it first.");
  }
  const preview = await previewDirectDepreciationReclass(sql);
  const applied: string[] = [];
  for (const row of preview.rows) {
    if (row.status !== "eligible") continue;
    const asset = await readAsset(sql, row.assetId);
    if (!asset) throw new Error("An asset in the dry run is gone. Nothing further was reclassified.");
    const existing = await liveBySource(sql, FA_RECLASS_SOURCE, reclassSourceId(row.voucherId));
    if (existing) continue;
    const contra = await ensureContra(sql, asset);
    const { postJournalEntry } = await journalApi();
    const journal = await postJournalEntry(sql, {
      date: row.date,
      voucherType: "JOURNAL",
      narration: `Reclassify depreciation — ${asset.name}`,
      sourceType: FA_RECLASS_SOURCE,
      sourceId: reclassSourceId(row.voucherId),
      createdBy: opts.createdBy || null,
      lines: reclassJournalLines(asset.code, contra.code, asset.name, row.amount),
    });
    await sql.query(
      `insert into asset_dep_conversions (id, original_voucher_id, original_line_id, asset_id, amount, reclass_voucher_id, status)
       values ($1,$2,$3,$4,$5,$6,'posted')`,
      [nid(), row.voucherId, row.lineId, asset.id, row.amount, journal.id],
    );
    applied.push(journal.id);
  }
  return { applied: applied.length, unresolved: preview.unresolved };
}
