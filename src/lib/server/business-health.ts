import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { ensureStaff, requireModule } from "@/lib/staff";
import { requireLicenceScreen } from "@/lib/module-flags";
import { isSuperAdminId } from "@/lib/super-admin";
import { money } from "@/lib/money";
import { groupDueReport } from "@/lib/due-report";
import { loadDueBillDocs, loadDueInvoiceDocs } from "@/lib/server/due-reports";
import { financialReport } from "@/lib/server/ledger";
import { resolvePlacement } from "@/lib/report-class";
import { buildTrialBalance } from "@/lib/trial-balance";
import { PERIOD_PURCHASES_SQL, PERIOD_SALES_SQL } from "@/lib/dashboard-sql";
import { CASH_GROUP, INVENTORY_GROUP, addDays, financialYear, groupTotal } from "@/lib/dashboard-stats";
import {
  DEFAULT_THRESHOLDS, ageBands, buildFindings, buildOutlook, isPeriodKind, marginOf, periodRange, previousRange, trendMonths, verdictOf, workingCapital,
  type Ageing, type Finding, type HealthFigures, type Outlook, type PeriodKind, type Thresholds, type Verdict, type WorkingCapital,
} from "@/lib/business-health";

/**
 * Fix 230: Reports > Business Health. Read-only. Profit and loss figures come from `ledger.financialReport` (the P&L / Balance Sheet
 * code), receivables and payables from the Due-list rows, so every tile equals the report it opens.
 */

type Sql = Awaited<ReturnType<typeof appSql>>;
type Fin = Awaited<ReturnType<typeof financialReport>>;

export type HealthTrendPoint = { key: string; label: string; netSales: number; gross: number; net: number; margin: number | null };

export type BusinessHealth = {
  today: string;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  kind: PeriodKind;
  /** Receivables, payables and the outlook are the position today even when the end date is earlier. */
  balancesAsOf: string;
  generatedAt: string;
  thresholds: Thresholds;
  figures: HealthFigures;
  taxPayable: number;
  taxFiledTo: string;
  expenses: number;
  trend: HealthTrendPoint[];
  wc: WorkingCapital;
  receivables: Ageing;
  payables: Ageing;
  outlook: Outlook;
  slowStock: { items: { id: string; code: string; name: string; value: number; lastSaleDays: number | null }[]; others: { count: number; value: number } };
  findings: Finding[];
  verdict: Verdict;
  quality: { tbBalanced: boolean; tbDifference: number; provisionalItems: number; unscheduledBills: number; negativeStockItems: number };
  notes: string[];
};

const iso = (v: unknown) => asStr(v).slice(0, 10);

function cleanDate(v: unknown): string {
  const s = asStr(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

async function fyStartOf(sql: Sql) {
  try {
    const rows = await sql.query<{ fy_start: string | null }>("select fy_start from settings where id = 'company'");
    return asStr(rows[0]?.fy_start);
  } catch {
    return "";
  }
}

async function latestFiledTo(sql: Sql): Promise<string> {
  try {
    const t = await sql.query<{ t: string | null }>("select to_regclass('tax_return_settlements')::text as t");
    if (!t[0]?.t) return "";
    const cols = await sql.query<{ n: number }>("select count(*)::int as n from information_schema.columns where table_name = 'tax_return_settlements' and column_name = 'voided_at'");
    const live = asNum(cols[0]?.n) > 0 ? "where voided_at is null" : "";
    const rows = await sql.query<{ d: unknown }>(`select max(to_date) as d from tax_return_settlements ${live}`);
    return iso(rows[0]?.d);
  } catch {
    return "";
  }
}

async function pendingCheques(sql: Sql, table: "receipts" | "vendor_payments", partyTable: string, partyCol: string): Promise<{ date: string; amount: number; party: string }[]> {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select r.cheque_date, r.amount, coalesce(p.name, r.description, r.notes, '') as party
       from ${table} r left join ${partyTable} p on p.id = r.${partyCol}
       where upper(coalesce(r.payment_method, '')) in ('CHEQUE', 'PDC', 'CHEQUE (PDC)') and coalesce(nullif(r.pdc_status, ''), 'PENDING') = 'PENDING' and r.cheque_date is not null`,
    );
    return rows.map((r) => ({ date: iso(r.cheque_date), amount: money(asNum(r.amount)), party: asStr(r.party) }));
  } catch {
    return [];
  }
}

async function slowStock(sql: Sql, asOf: string, slowDays: number) {
  const cutoff = addDays(asOf, -slowDays);
  const run = (kindFilter: string) =>
    sql.query<Record<string, unknown>>(
      `select i.id, coalesce(i.code, '') as code, i.name, coalesce(i.stock_qty, 0) as qty, coalesce(i.cost_price, 0) as cost,
              max(sm.move_date) filter (where sm.type = 'OUT' and sm.move_date <= $1::date) as last_out,
              min(sm.move_date) as first_move
       from items i left join stock_movements sm on sm.item_id = i.id
       where coalesce(i.stock_qty, 0) > 0.0001 and not coalesce(i.is_service, false) ${kindFilter}
       group by i.id, i.code, i.name, i.stock_qty, i.cost_price`,
      [asOf],
    );
  let rows: Record<string, unknown>[];
  try {
    rows = await run("and coalesce(i.item_kind, 'INVENTORY') not in ('SERVICE', 'EXPENSE')");
  } catch {
    rows = await run("");
  }
  const slow = rows
    .map((r) => {
      const last = iso(r.last_out);
      const first = iso(r.first_move);
      const old = last ? last <= cutoff : first ? first <= cutoff : false;
      return { id: asStr(r.id), code: asStr(r.code), name: asStr(r.name), value: money(asNum(r.qty) * asNum(r.cost)), last, old };
    })
    .filter((r) => r.old && r.value > 0.004)
    .sort((a, b) => b.value - a.value);
  const top = slow.slice(0, 3).map((r) => ({ id: r.id, code: r.code, name: r.name, value: r.value, lastSaleDays: r.last ? Math.round((Date.parse(asOf) - Date.parse(r.last)) / 86400000) : null }));
  const rest = slow.slice(3);
  return { all: slow, items: top, others: { count: rest.length, value: money(rest.reduce((s, r) => s + r.value, 0)) } };
}

export const getBusinessHealth = createServerFn({ method: "GET", name: "business-health.getBusinessHealth" })
  .middleware([authMiddleware])
  .validator((d?: { kind?: unknown; from?: unknown; to?: unknown; thresholds?: unknown }) => ({
    kind: isPeriodKind(d?.kind) ? d.kind : ("mtd" as PeriodKind),
    from: cleanDate(d?.from),
    to: cleanDate(d?.to),
  }))
  .handler(async ({ data, context }): Promise<BusinessHealth> => {
    const sql = await appSql();
    requireLicenceScreen("businessHealth", "Business Health"); // Fix 764: its own licence box
    await requireModule(sql, context.userId, "reports", "view");
    const staff = await ensureStaff(sql, context.userId);
    // Profit, cash and stock are for the administrator and the accountant, like the dashboard cards of the same figures.
    const role = String(staff.role || "").toUpperCase();
    if (!(isSuperAdminId(context.userId) || role === "ADMIN" || role === "SUPERADMIN" || role === "ACCOUNTANT")) {
      throw new Error("The Business Health report is for the administrator and the accountant.");
    }
    const today = new Date().toISOString().slice(0, 10);
    const fy = financialYear(today, await fyStartOf(sql));
    const range = periodRange(data.kind, today, fy, { from: data.from, to: data.to });
    const prev = previousRange(range.from, range.to);
    const thresholds = DEFAULT_THRESHOLDS;

    const cache = new Map<string, Fin>();
    const fin = async (from: string, to: string) => {
      const key = `${from}|${to}`;
      let hit = cache.get(key);
      if (!hit) {
        hit = await financialReport({ data: { from, to } });
        cache.set(key, hit);
      }
      return hit;
    };
    const summarize = (f: Fin) => ({ sales: money(f.trading.salesTotal), cogs: money(f.trading.cogsTotal), gross: money(f.trading.gross), expenses: money(f.pl.expTotal), net: money(f.pl.net) });

    const cur = await fin(range.from, range.to);
    const c = summarize(cur);
    const p = summarize(await fin(prev.from, prev.to));
    const groupOf = (row: { code: string; type: string; reportGroup?: string | null }) => resolvePlacement({ code: row.code, type: row.type, reportGroup: row.reportGroup }).groupId;
    const sectionOf = (row: { code: string; type: string; reportGroup?: string | null }) => resolvePlacement({ code: row.code, type: row.type, reportGroup: row.reportGroup }).section;
    const cash = groupTotal(cur.balance.assets, groupOf, CASH_GROUP).total;
    const inventoryLedger = groupTotal(cur.balance.assets, groupOf, INVENTORY_GROUP).total;
    const currentAssets = money(cur.balance.assets.filter((r) => sectionOf(r) === "asset.current").reduce((s, r) => s + r.balance, 0));
    const currentLiabilities = money(cur.balance.liabilities.filter((r) => sectionOf(r) === "liability.current").reduce((s, r) => s + r.balance, 0));
    const taxIn = groupTotal(cur.balance.assets, groupOf, "asset.current.tax").total;
    const taxOut = groupTotal(cur.balance.liabilities, groupOf, "liability.current.tax").total;
    const tb = buildTrialBalance(cur.summary);

    // Six months of trend; the periods already worked out are reused.
    const trend: HealthTrendPoint[] = [];
    for (const m of trendMonths(range.to, 6)) {
      const s = summarize(await fin(m.from, m.to));
      trend.push({ key: m.key, label: m.label, netSales: s.sales, gross: s.gross, net: s.net, margin: marginOf(s.sales, s.gross) });
    }

    // Working capital over the last 90 days.
    const winFrom = addDays(range.to, -89);
    const win = summarize(await fin(winFrom, range.to));
    const sales90 = await sql.query<{ total: number }>(PERIOD_SALES_SQL, [winFrom, range.to]);
    const purchases90 = await sql.query<{ total: number }>(PERIOD_PURCHASES_SQL, [winFrom, range.to]);

    // Receivables and payables: the Due-list rows, aged from the document date; overdue from the due date when it is known (Fix 406).
    const invoiceReport = groupDueReport(await loadDueInvoiceDocs(sql), { asOf: today }, `${today} 00:00`);
    const billReport = groupDueReport(await loadDueBillDocs(sql), { asOf: today }, `${today} 00:00`);
    const toAge = (rep: typeof invoiceReport) =>
      rep.groups.flatMap((g) => g.rows.map((r) => ({ date: r.date, dueDate: r.dueDate, outstanding: r.outstanding, partyId: g.partyId, partyName: g.partyName })));
    const receivables = ageBands(toAge(invoiceReport), today, { topBy: "overdue" });
    const payables = ageBands(toAge(billReport), today, { topBy: "balance" });

    const stock = await slowStock(sql, range.to, thresholds.slowDays);
    const slowValue = money(stock.all.reduce((s, r) => s + r.value, 0));
    const inventory = inventoryLedger;

    let negativeStockItems: number;
    let provisionalItems: number;
    try {
      const neg = await sql.query<{ n: number }>(
        `select count(*)::int as n from items i where coalesce(i.stock_qty, 0) < -0.0001 and not coalesce(i.is_service, false) and coalesce(i.item_kind, 'INVENTORY') not in ('SERVICE', 'EXPENSE')`,
      );
      negativeStockItems = asNum(neg[0]?.n);
    } catch {
      negativeStockItems = 0;
    }
    try {
      const prov = await sql.query<{ n: number }>("select count(distinct item_id)::int as n from stock_shortages where coalesce(qty_open, 0) > 0.0001");
      provisionalItems = asNum(prov[0]?.n);
    } catch {
      provisionalItems = 0;
    }

    const wc = workingCapital({
      receivables: receivables.total,
      payables: payables.total,
      inventory,
      sales: money(asNum(sales90[0]?.total)),
      purchases: money(asNum(purchases90[0]?.total)),
      cogs: win.cogs,
      costs: money(win.cogs + win.expenses),
      windowDays: 90,
      cash,
      currentAssets,
      currentLiabilities,
    });

    const outlook = buildOutlook(
      today,
      cash,
      await pendingCheques(sql, "vendor_payments", "suppliers", "supplier_id"),
      await pendingCheques(sql, "receipts", "customers", "customer_id"),
      { count: payables.docCount, amount: payables.total },
      receivables.overdue,
    );

    const figures: HealthFigures = {
      netSales: c.sales,
      prevNetSales: p.sales,
      cogs: c.cogs,
      prevCogs: p.cogs,
      grossMargin: marginOf(c.sales, c.gross),
      prevGrossMargin: marginOf(p.sales, p.gross),
      netProfit: c.net,
      prevNetProfit: p.net,
      cash,
      receivables,
      payables,
      inventory,
      slowStockValue: slowValue,
      slowStockItems: stock.all.length,
      provisionalItems,
      negativeStockItems,
      unscheduledBills: payables.docCount,
      unscheduledBillsAmount: payables.total,
      wc,
      tbDifference: tb.balanced ? 0 : Math.abs(tb.difference),
      auditorErrors: null,
    };
    const findings = buildFindings(figures, thresholds, { amount: (n) => n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) });
    const verdict = verdictOf(figures, findings);
    const notes: string[] = [];
    if (range.to < today) notes.push(`Receivables, payables and the next 30 days are the position today (${today}), not on ${range.to}.`);
    notes.push("Ages are counted from the document date; overdue uses each document's due date.");
    return {
      today,
      from: range.from,
      to: range.to,
      prevFrom: prev.from,
      prevTo: prev.to,
      kind: data.kind,
      balancesAsOf: today,
      generatedAt: new Date().toISOString(),
      thresholds,
      figures,
      taxPayable: money(taxOut - taxIn),
      taxFiledTo: await latestFiledTo(sql),
      expenses: c.expenses,
      trend,
      wc,
      receivables,
      payables,
      outlook,
      slowStock: { items: stock.items, others: stock.others },
      findings,
      verdict,
      quality: { tbBalanced: tb.balanced, tbDifference: tb.balanced ? 0 : Math.abs(tb.difference), provisionalItems, unscheduledBills: payables.docCount, negativeStockItems },
      notes,
    };
  });
