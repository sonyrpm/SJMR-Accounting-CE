import { AC } from "@/lib/journal";
import { replayStock, type CostEvent } from "@/lib/stock-cost";
import { stockValuationMethod } from "@/lib/stock";
import { checkTaxTables, TAX_CHECK_TABLES } from "@/lib/tax/check";
import type { Sql } from "@/lib/db";
import { withTx } from "@/lib/app-db";
import { postJournalEntry, LIVE_VOUCHER_SQL } from "@/lib/journal";
import { money, moneyHalfUnit } from "@/lib/money";
import { nid } from "@/lib/ids";
import { localTodayISO } from "@/lib/utils";
import {
  closingLines,
  fiscalPeriod,
  fiscalPeriods,
  isoDay,
  type ClosingBalance,
  type FiscalConfig,
} from "@/lib/year-end";
import { exportBooksFrom, type BooksFile } from "@/lib/local-backup";
export type YearBackup = (file: BooksFile) => Promise<string>;
export async function yearConfig(sql: Sql): Promise<FiscalConfig> {
  const rows = await sql.query<FiscalConfig>(
    "select * from year_end_config where id='company'",
  );
  if (!rows[0])
    throw new Error(
      "Year-end schema is not ready. Restart SJMR after installing the update.",
    );
  return {
    ...rows[0],
    first_date: rows[0].first_date ? isoDay(rows[0].first_date) : null,
  };
}
export async function yearRevision(sql: Sql) {
  return String(
    (
      await sql.query<{ revision: string }>(
        "select revision::text from year_end_guard where id='company'",
      )
    )[0].revision,
  );
}
export async function lockYearWriter(sql: Sql) {
  await sql.query(
    "select id from year_end_guard where id='company' for update",
  );
}
export async function yearOverview(sql: Sql) {
  const config = await yearConfig(sql);
  const company = (
    await sql.query<Record<string, unknown>>(
      "select company_name,currency from settings where id='company'",
    )
  )[0];
  const history = await sql.query<Record<string, unknown>>(
    "select r.*, case when r.actor='superadmin-local' then 'Main PC' else coalesce(s.name,r.actor) end as actor_name from year_end_runs r left join staff_users s on s.user_id=r.actor order by r.created_at desc,r.id",
  );
  const saved = await sql.query<Record<string, unknown>>(
    "select * from year_end_periods order by start_date",
  );
  const years: (ReturnType<typeof fiscalPeriods>[number] & {
    status?: string;
    revision?: number;
  })[] = fiscalPeriods(config, localTodayISO()).map(
    (p) => ({ ...p, ...saved.find((r) => isoDay(r.start_date) === p.start) }),
  );
  const equity = await sql.query<{ code: string; name: string }>(
    "select code,name from accounts where type='EQUITY' and is_active=true order by code",
  );
  return { config, company, history, years, equity };
}
export async function prepareYear(sql: Sql, start: string) {
  start = isoDay(start);
  const config = await yearConfig(sql);
  const period = fiscalPeriod(start, config);
  if (period.start !== start)
    throw new Error("Select the start of a configured financial year.");
  const revision = await yearRevision(sql);
  const errors: string[] = [],
    warnings: string[] = [];
  if (!config.enabled)
    errors.push("Enable Year-End Closing tools before closing.");
  if (period.end > localTodayISO())
    errors.push("This financial year has not ended.");
  const periods = await sql.query<{
    start_date: string;
    status: string;
    revision: number;
  }>("select * from year_end_periods order by start_date");
  if (
    periods.some((p) => isoDay(p.start_date) === start && p.status === "CLOSED")
  )
    errors.push("This year is already closed.");
  const older = fiscalPeriods(config, period.end).filter(
    (p) =>
      p.start < start &&
      !periods.some(
        (r) => isoDay(r.start_date) === p.start && r.status === "CLOSED",
      ),
  );
  if (older.length)
    errors.push(
      `Close earlier years first: ${older.map((p) => p.start).join(", ")}.`,
    );
  if (
    periods.some((p) => isoDay(p.start_date) > start && p.status === "CLOSED")
  )
    errors.push("A later year is closed. Reopen later years newest first.");
  const accounts = await sql.query<{
    code: string;
    name: string;
    type: string;
    is_active: boolean;
  }>("select code,name,type,is_active from accounts order by code");
  if (
    !accounts.some(
      (a) =>
        a.code === config.equity_code && a.type === "EQUITY" && a.is_active,
    )
  )
    errors.push("Select an active retained-earnings equity account.");
  const lines = await sql.query<{
    account_code: string;
    account_name: string;
    type: string;
    debit: number;
    credit: number;
    voucher_date: string;
    source_type: string;
    journal_id: string;
    party_type: string;
    party_id: string;
  }>(
    `select l.account_code,l.account_name,a.type,l.debit,l.credit,v.voucher_date,v.source_type,v.id as journal_id,l.party_type,l.party_id from vouchers v join voucher_lines l on l.voucher_id=v.id left join accounts a on a.code=l.account_code where v.voucher_date<=$1 and ${LIVE_VOUCHER_SQL}`,
    [period.end],
  );
  const balances: ClosingBalance[] = accounts.map((a) => ({
    ...a,
    debit: 0,
    credit: 0,
  }));
  const byCode = new Map(balances.map((a) => [a.code, a]));
  let operatingProfit = 0;
  const totals = new Map<string, number>();
  for (const l of lines) {
    if (
      !byCode.has(l.account_code) ||
      !["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"].includes(l.type)
    ) {
      errors.push(
        `Missing or invalid posting account: ${l.account_code} (${l.journal_id}).`,
      );
      continue;
    }
    const a = byCode.get(l.account_code)!;
    a.debit += Number(l.debit);
    a.credit += Number(l.credit);
    totals.set(
      l.journal_id,
      (totals.get(l.journal_id) || 0) + Number(l.debit) - Number(l.credit),
    );
    if (
      isoDay(l.voucher_date) >= start &&
      !["YEAR_END_CLOSE", "YEAR_END_REOPEN"].includes(l.source_type) &&
      ["REVENUE", "EXPENSE"].includes(l.type)
    )
      operatingProfit += Number(l.credit) - Number(l.debit);
  }
  for (const [id, total] of totals)
    if (Math.abs(money(total)) >= moneyHalfUnit())
      errors.push(`Unbalanced source journal: ${id}.`);
  if (
    Math.abs(money(balances.reduce((s, a) => s + a.debit - a.credit, 0))) >=
    moneyHalfUnit()
  )
    errors.push("Trial Balance does not balance.");
  const earliest = (
    await sql.query<{ day: string }>(
      "select min(voucher_date)::text as day from vouchers",
    )
  )[0]?.day;
  if (earliest && earliest < config.first_date!)
    errors.push(
      `Journal history starts on ${earliest}, before the confirmed first accounting date. Review the conversion boundary.`,
    );
  const candidates = await sql.query<{
    id: string;
    ref_no: string;
    narration: string;
    voucher_date: string;
  }>(
    `select v.id,v.ref_no,v.narration,v.voucher_date from vouchers v where v.voucher_date<=$1 and ${LIVE_VOUCHER_SQL} and coalesce(v.source_type,'') not in ('YEAR_END_CLOSE','YEAR_END_REOPEN') and not exists(select 1 from year_end_legacy x where x.journal_id=v.id) and exists(select 1 from voucher_lines l join accounts a on a.code=l.account_code where l.voucher_id=v.id and a.type='EQUITY') and exists(select 1 from voucher_lines l join accounts a on a.code=l.account_code where l.voucher_id=v.id and a.type in ('REVENUE','EXPENSE'))`,
    [period.end],
  );
  if (candidates.length)
    errors.push(
      "Review the listed historical equity / income / expense journals before closing.",
    );
  const legacy = await sql.query<{ journal_id: string }>(
    "select journal_id from year_end_legacy where treatment='CLOSING'",
  );
  for (const l of lines)
    if (
      isoDay(l.voucher_date) >= start &&
      legacy.some((r) => r.journal_id === l.journal_id) &&
      ["REVENUE", "EXPENSE"].includes(l.type)
    )
      operatingProfit -= Number(l.credit) - Number(l.debit);
  const drafts = await sql.query<{ id: string; ref: string }>(
    "select id,invoice_no as ref from invoices where invoice_date between $1 and $2 and status='DRAFT' union all select id,coalesce(supplier_inv_no,'') as ref from purchases where purchase_date between $1 and $2 and status='DRAFT'",
    [start, period.end],
  );
  if (drafts.length)
    warnings.push(`${drafts.length} draft invoices / purchases need review.`);
  const stock = await sql.query<{ id: string; quantity: number }>(
    "select item_id as id,sum(case when type='IN' then quantity else -quantity end)::float as quantity from stock_movements where move_date<=$1 group by item_id",
    [period.end],
  );
  if (stock.some((s) => Number(s.quantity) < 0))
    warnings.push("Negative stock exists at year-end.");
  const shortages = await sql.query<{ id: string }>(
    "select id from stock_shortages where short_date<=$1 and qty_open>0",
    [period.end],
  );
  if (shortages.length)
    warnings.push(
      `${shortages.length} sales shortages still have provisional costs; later receipts may require adjustments.`,
    );
  warnings.push(
    "Review bank reconciliation, stock valuation against GL, tax returns, temporary accounts, depreciation and accruals. No automatic adjustments are posted.",
  );
  const parties = await sql.query<Record<string, unknown>>(
    `select l.party_type,l.party_id,sum(l.debit-l.credit)::float as balance from voucher_lines l join vouchers v on v.id=l.voucher_id where v.voucher_date<=$1 and ${LIVE_VOUCHER_SQL} and coalesce(l.party_id,'')<>'' group by l.party_type,l.party_id`,
    [period.end],
  );
  const method = await stockValuationMethod(sql);
  const movements = await sql.query<Record<string, unknown>>(
    "select * from stock_movements where move_date<=$1 order by move_date,created_at,id",
    [period.end],
  );
  const values = await sql.query<Record<string, unknown>>(
    "select * from stock_value_events where event_date<=$1 order by event_date,created_at,id",
    [period.end],
  );
  const items = await sql.query<Record<string, unknown>>(
    "select * from items where coalesce(is_service,false)=false and coalesce(item_kind,'INVENTORY') not in ('SERVICE','EXPENSE')",
  );
  const stockValuation = items.map((item) => {
    const events: CostEvent[] = [];
    movements.forEach((m, i) => {
      if (m.item_id !== item.id) return;
      const common = {
        id: String(m.id),
        date: isoDay(m.move_date),
        seq: i,
        qty: Number(m.quantity),
      };
      events.push(
        m.type === "IN"
          ? { ...common, kind: "in", unitCost: Number(m.unit_cost || 0) }
          : { ...common, kind: "out" },
      );
    });
    values.forEach((v, i) => {
      if (v.item_id === item.id)
        events.push({
          kind: "value",
          id: String(v.id),
          date: isoDay(v.event_date),
          seq: 100000 + i,
          amount: Number(v.amount),
        });
    });
    const replay = events.length ? replayStock(method, events) : null;
    return {
      id: String(item.id),
      code: String(item.code || ""),
      name: String(item.name),
      qty: replay?.qty ?? Number(item.stock_qty || 0),
      value:
        replay?.value ??
        money(Number(item.stock_qty || 0) * Number(item.cost_price || 0)),
      historical: !!replay,
    };
  });
  const stockTotal = money(stockValuation.reduce((n, r) => n + r.value, 0));
  const inventory = byCode.get(AC.INVENTORY);
  const stockLedger = money((inventory?.debit || 0) - (inventory?.credit || 0));
  const stockReconciliation = {
    method,
    subledger: stockTotal,
    ledger: stockLedger,
    difference: money(stockTotal - stockLedger),
    items: stockValuation,
  };
  if (stockReconciliation.difference)
    warnings.push(
      `Stock valuation differs from inventory GL by ${stockReconciliation.difference}.`,
    );
  if (stockValuation.some((r) => !r.historical && (r.qty || r.value)))
    warnings.push(
      "Stock without dated movements uses current master quantity / cost; verify the historical opening boundary manually.",
    );
  const taxTables: Record<string, Record<string, unknown>[]> = {};
  for (const table of TAX_CHECK_TABLES)
    taxTables[table] = await sql.query<Record<string, unknown>>(
      `select * from ${table}`,
    );
  const dates: Record<string, string> = {
    invoices: "invoice_date",
    purchases: "purchase_date",
    credit_notes: "credit_date",
    debit_notes: "debit_date",
    proformas: "proforma_date",
    quotations: "quotation_date",
  };
  for (const [table, key] of Object.entries(dates))
    if (taxTables[table])
      taxTables[table] = taxTables[table].filter(
        (r) => isoDay(r[key]) <= period.end,
      );
  const regime = (
    await sql.query<{ tax_regime: string }>(
      "select tax_regime from settings where id='company'",
    )
  )[0]?.tax_regime;
  const tax = checkTaxTables(taxTables, { regime });
  if (tax.differences.length)
    warnings.push(
      `${tax.differences.length} saved-document tax differences need review; no tax adjustment is created by closing.`,
    );
  if (tax.summary.some((r) => r.skipped > 0 || r.noJournal > 0))
    warnings.push(
      "Some tax documents were skipped or have no journal. Review tax coverage.",
    );
  const bankAccounts = accounts.filter((a) => /bank/i.test(a.name));
  const pending = await sql.query<{ n: number }>(
    "select count(*)::int as n from payroll_runs where period_to<=$1 and lower(status)='draft'",
    [period.end],
  );
  if (Number(pending[0]?.n))
    warnings.push(`${pending[0].n} draft payroll runs require review.`);
  const laterLegacy = await sql.query<{ journal_id: string }>(
    "select x.journal_id from year_end_legacy x join vouchers v on v.id=x.journal_id where x.treatment='CLOSING' and v.voucher_date>$1",
    [period.end],
  );
  if (laterLegacy.length)
    errors.push(
      "A later historical closing journal exists. Review and reverse the later closing through its original journal workflow before closing this older year.",
    );
  const preview = closingLines(balances, config.equity_code);
  return {
    period,
    revision,
    config,
    errors: [...new Set(errors)],
    warnings,
    balances,
    operatingProfit: money(operatingProfit),
    preview,
    parties,
    stock,
    stockReconciliation,
    tax,
    bankAccounts,
    drafts,
    candidates,
    generatedAt: new Date().toISOString(),
  };
}
export type CloseInput = {
  start: string;
  requestKey: string;
  revision: string;
  acknowledged: boolean;
  reason?: string;
};
/** Preview/backup never holds a write transaction. The exact revision is checked after backup and under the writer lock. */
export async function closeYear(
  sql: Sql,
  actor: string,
  data: CloseInput,
  backup: YearBackup,
) {
  if (!data.requestKey || data.requestKey.length > 120)
    throw new Error("Missing close request identity.");
  const done = await sql.query<Record<string, unknown>>(
    "select * from year_end_runs where request_key=$1",
    [data.requestKey],
  );
  if (done[0]) {
    if (isoDay(done[0].start_date) !== data.start || done[0].action !== "CLOSE")
      throw new Error("Request identity was used for another action.");
    return done[0];
  }
  const prepared = await prepareYear(sql, data.start);
  if (prepared.errors.length) throw new Error(prepared.errors.join("\n"));
  if (prepared.revision !== data.revision)
    throw new Error("The books changed. Refresh the checklist.");
  if (!data.acknowledged)
    throw new Error("Review and acknowledge the checklist warnings first.");
  const file = await exportBooksFrom(sql);
  if ((await yearRevision(sql)) !== data.revision)
    throw new Error("The books changed while backing up. Refresh and retry.");
  const backupRef = await backup(file);
  if (!backupRef) throw new Error("A verified company backup is required.");
  return withTx(sql, async () => {
    await lockYearWriter(sql);
    const retry = await sql.query<Record<string, unknown>>(
      "select * from year_end_runs where request_key=$1",
      [data.requestKey],
    );
    if (retry[0]) return retry[0];
    const check = await prepareYear(sql, data.start);
    if (
      check.errors.length ||
      check.revision !== data.revision ||
      JSON.stringify(check.config) !== JSON.stringify(prepared.config)
    )
      throw new Error(
        "The books or configuration changed. Refresh the checklist before closing.",
      );
    const id = nid();
    const old = await sql.query<{ revision: number }>(
      "select revision from year_end_periods where id=$1",
      [data.start],
    );
    const revision = (old[0]?.revision || 0) + 1;
    const journal = check.preview.lines.length
      ? await postJournalEntry(sql, {
          date: check.period.end,
          voucherType: "JOURNAL",
          refNo: `YEC-${data.start}-R${revision}`,
          narration: `Year-end closing ${data.start} to ${check.period.end}`,
          sourceType: "YEAR_END_CLOSE",
          sourceId: id,
          createdBy: actor,
          lines: check.preview.lines,
        })
      : null;
    await sql.query(
      "insert into year_end_runs(id,request_key,start_date,end_date,revision,action,journal_id,equity_code,backup_ref,snapshot,actor) values($1,$2,$3,$4,$5,'CLOSE',$6,$7,$8,$9,$10)",
      [
        id,
        data.requestKey,
        data.start,
        check.period.end,
        revision,
        journal?.id || null,
        check.config.equity_code,
        backupRef,
        JSON.stringify(check),
        actor,
      ],
    );
    await sql.query(
      "insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values($1::text,$1::date,$2,'CLOSED',$3,$4) on conflict(id) do update set status='CLOSED',revision=excluded.revision,close_id=excluded.close_id",
      [data.start, check.period.end, revision, id],
    );
    await sql.query(
      "update year_end_guard set revision=revision+1 where id='company'",
    );
    return (
      await sql.query<Record<string, unknown>>(
        "select * from year_end_runs where id=$1",
        [id],
      )
    )[0];
  });
}
export async function reopenYear(
  sql: Sql,
  actor: string,
  data: { start: string; requestKey: string; reason: string },
  backup: YearBackup,
) {
  isoDay(data.start);
  if (!data.requestKey || !data.reason.trim())
    throw new Error("A request identity and reason are required.");
  const prior = await sql.query<Record<string, unknown>>(
    "select * from year_end_runs where request_key=$1",
    [data.requestKey],
  );
  if (prior[0]) {
    if (
      prior[0].action !== "REOPEN" ||
      isoDay(prior[0].start_date) !== data.start
    )
      throw new Error("Request identity was already used.");
    return prior[0];
  }
  const revision = await yearRevision(sql);
  const backupRef = await backup(await exportBooksFrom(sql));
  if (!backupRef) throw new Error("A verified company backup is required.");
  return withTx(sql, async () => {
    await lockYearWriter(sql);
    const retry = await sql.query<Record<string, unknown>>(
      "select * from year_end_runs where request_key=$1",
      [data.requestKey],
    );
    if (retry[0]) return retry[0];
    if ((await yearRevision(sql)) !== revision)
      throw new Error("The books changed. Refresh and retry reopening.");
    const p = (
      await sql.query<{
        status: string;
        close_id: string;
        end_date: string;
        revision: number;
      }>("select * from year_end_periods where id=$1", [data.start])
    )[0];
    if (!p || p.status !== "CLOSED")
      throw new Error("This year is not closed.");
    if (
      (
        await sql.query(
          "select id from year_end_periods where start_date>$1 and status='CLOSED'",
          [data.start],
        )
      ).length
    )
      throw new Error("Reopen later closed years first.");
    const original = (
      await sql.query<{ journal_id: string; equity_code: string }>(
        "select * from year_end_runs where id=$1",
        [p.close_id],
      )
    )[0];
    await sql.query(
      "update year_end_periods set status='REOPENED' where id=$1",
      [data.start],
    );
    const lines = original.journal_id
      ? await sql.query<{
          account_code: string;
          debit: number;
          credit: number;
        }>(
          "select account_code,debit,credit from voucher_lines where voucher_id=$1",
          [original.journal_id],
        )
      : [];
    const id = nid();
    const journal = lines.length
      ? await postJournalEntry(sql, {
          date: isoDay(p.end_date),
          voucherType: "JOURNAL",
          refNo: `YER-${data.start}-R${p.revision}`,
          narration: `Reopen year: ${data.reason}`,
          sourceType: "YEAR_END_REOPEN",
          sourceId: id,
          createdBy: actor,
          lines: lines.map((l) => ({
            code: l.account_code,
            debit: Number(l.credit),
            credit: Number(l.debit),
            narration: data.reason,
          })),
        })
      : null;
    await sql.query(
      "insert into year_end_runs(id,request_key,start_date,end_date,revision,action,journal_id,linked_run_id,equity_code,backup_ref,snapshot,actor,reason) values($1,$2,$3,$4,$5,'REOPEN',$6,$7,$8,$9,$10,$11,$12)",
      [
        id,
        data.requestKey,
        data.start,
        isoDay(p.end_date),
        p.revision,
        journal?.id || null,
        p.close_id,
        original.equity_code,
        backupRef,
        JSON.stringify({ original: p.close_id }),
        actor,
        data.reason,
      ],
    );
    await sql.query(
      "update year_end_guard set revision=revision+1 where id='company'",
    );
    return (
      await sql.query<Record<string, unknown>>(
        "select * from year_end_runs where id=$1",
        [id],
      )
    )[0];
  });
}
