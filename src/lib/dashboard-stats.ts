import { fyStartMonth } from "./doc-sequence.ts";
import { money } from "./money.ts";
import type { DueReport } from "./due-report.ts";
import type { ModuleKey } from "./permissions.ts";

/**
 * Fix 123: dashboard cards and warnings that need figures beyond `masters.getDashboard`.
 * Pure rules only (dates, links, wording). The figures come from `dashboard.getDashboardStats`, which uses the same
 * queries / report actions as the report each card opens, so the card and its report show the same number.
 */

export type StatMetric =
  | "year_sales"
  | "year_purchases"
  | "month_purchases"
  | "overdue_ar"
  | "overdue_ap"
  | "gross_profit"
  | "net_profit"
  | "cash_bank"
  | "stock_value";

/** `module` = the permission needed to see the figure; `report` = the report the card opens. */
export const STAT_METRICS: Record<StatMetric, { module: ModuleKey; label: string }> = {
  year_sales: { module: "invoices", label: "Year sales" },
  year_purchases: { module: "purchases", label: "Year purchases" },
  month_purchases: { module: "purchases", label: "Month purchases" },
  overdue_ar: { module: "invoices", label: "Overdue receivables" },
  overdue_ap: { module: "purchases", label: "Overdue payables" },
  gross_profit: { module: "reports", label: "Gross profit (year)" },
  net_profit: { module: "reports", label: "Net profit (year)" },
  cash_bank: { module: "reports", label: "Cash & bank" },
  stock_value: { module: "reports", label: "Stock value" },
};

export function isStatMetric(value: unknown): value is StatMetric {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(STAT_METRICS, value);
}

export const OVERDUE_DAYS_DEFAULT = 30;
export const OVERDUE_DAYS_MAX = 365;

export function cleanDays(value: unknown, fallback = OVERDUE_DAYS_DEFAULT): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(OVERDUE_DAYS_MAX, n));
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})/;

function parts(iso: string): [number, number, number] {
  const m = ISO.exec(String(iso || ""));
  if (!m) throw new Error(`Not a date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number) {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Last day of the month of `iso`. */
export function monthEnd(iso: string): string {
  const [y, m] = parts(iso);
  const t = new Date(Date.UTC(y, m, 0));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function monthRange(todayISO: string): { from: string; to: string } {
  const [y, m] = parts(todayISO);
  return { from: fmt(y, m, 1), to: monthEnd(todayISO) };
}

/** The company's financial year that contains `todayISO` (Settings > financial year start month; empty = January). */
export function financialYear(todayISO: string, fyStart: string): { from: string; to: string } {
  const [y, m] = parts(todayISO);
  const start = fyStartMonth(fyStart);
  const startYear = m >= start ? y : y - 1;
  const from = fmt(startYear, start, 1);
  const next = new Date(Date.UTC(startYear + 1, start - 1, 1));
  const to = addDays(fmt(next.getUTCFullYear(), next.getUTCMonth() + 1, 1), -1);
  return { from, to };
}

/** Documents dated on or before this day are "older than N days". Same rule as the Due list "Document to" filter. */
export function overdueCutoff(todayISO: string, days: number): string {
  return addDays(todayISO, -cleanDays(days));
}

export type StatCell = {
  value: number;
  count: number;
  /** Customers / vendors (overdue cards), accounts (cash card). */
  parties: number;
  from: string;
  to: string;
  days?: number;
  denied?: boolean;
};

/** Open documents dated on or before `cutoff`, from a Due list: the same rows and sum as that list with "Document to" = cutoff. */
export function overdueOf(report: Pick<DueReport, "groups">, cutoff: string): { value: number; count: number; parties: number } {
  let value = 0;
  let count = 0;
  const parties = new Set<string>();
  for (const group of report.groups) {
    for (const row of group.rows) {
      if (row.date > cutoff) continue;
      value = money(value + row.outstanding);
      count += 1;
      parties.add(group.partyId);
    }
  }
  return { value, count, parties: parties.size };
}

export type WarningId = "tb_diff" | "negative_cash" | "over_settled" | "overdue_ar" | "overdue_ap" | "negative_stock" | "provisional_cost" | "large_books" | "petty_unposted";

/** Large books on the standard database (Owner 2026-11-03): advice only, never blocks anything. About 100,000 invoices or 1 GB on disk. */
export const LARGE_BOOKS = { invoices: 100_000, bytes: 1_073_741_824 } as const;
export function isLargeBooks(v: { invoices: number; bytes: number }): boolean {
  return v.invoices >= LARGE_BOOKS.invoices || v.bytes >= LARGE_BOOKS.bytes;
}

export type Warning = {
  id: WarningId;
  level: "danger" | "warn";
  count: number;
  amount: number;
  parties: number;
  days?: number;
  /** over_settled only: which due list shows it. */
  side?: "ar" | "ap";
  /** petty_unposted only (Fix 842): the oldest earlier month with petty cash expenses not yet posted, YYYY-MM. */
  month?: string;
};

export function warningText(w: Warning, fmtAmount: (n: number) => string = (n) => String(money(n))): string {
  const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  switch (w.id) {
    case "tb_diff":
      return `Trial Balance does not balance: difference ${fmtAmount(w.amount)}`;
    case "negative_cash":
      return `${s(w.count, "cash / bank account has", "cash / bank accounts have")} a credit balance (${fmtAmount(w.amount)})`;
    case "over_settled":
      return `${s(w.count, "document is", "documents are")} settled for more than ${w.count === 1 ? "its" : "their"} total (a refund or credit may be due)`;
    case "overdue_ar":
      return `${fmtAmount(w.amount)} from ${s(w.parties, "customer", "customers")} is older than ${w.days ?? OVERDUE_DAYS_DEFAULT} days (${s(w.count, "invoice", "invoices")})`;
    case "overdue_ap":
      return `${fmtAmount(w.amount)} to ${s(w.parties, "vendor", "vendors")} is older than ${w.days ?? OVERDUE_DAYS_DEFAULT} days (${s(w.count, "bill", "bills")})`;
    case "negative_stock":
      return `${s(w.count, "item has", "items have")} negative stock`;
    case "provisional_cost":
      return `${s(w.count, "item was", "items were")} sold before the stock arrived (provisional cost)`;
    case "petty_unposted":
      return `Petty cash: ${pettyMonthName(w.month)} not posted · ${s(w.parties, "person", "people")} · ${fmtAmount(w.amount)}${w.count > 1 ? ` (${w.count} months waiting)` : ""}`;
    case "large_books":
      return `Your books are large (${w.count.toLocaleString("en-US")} invoices${w.amount > 0 ? `, about ${Math.round(w.amount).toLocaleString("en-US")} MB on disk` : ""}). The standard database slows down with books this size; PostgreSQL stays fast. Move to PostgreSQL in Companies › Database engine.`;
  }
}

/** Fix 842: one Attention row for petty cash months that wait for posting: the oldest month, its people and amount, and how many months wait. */
export function pettyUnpostedWarning(rows: Array<{ month: string; people: number; total: number }>): Warning | null {
  const waiting = rows.filter((r) => /^\d{4}-\d{2}$/.test(r.month) && r.total > 0).sort((a, b) => a.month.localeCompare(b.month));
  const first = waiting[0];
  if (!first) return null;
  return { id: "petty_unposted", level: "warn", count: waiting.length, amount: money(first.total), parties: first.people, month: first.month };
}

function pettyMonthName(month?: string) {
  const [y, m] = String(month || "").split("-").map(Number);
  return y && m ? new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : "an earlier month";
}

function report(tab: string, from?: string, to?: string) {
  const q = new URLSearchParams();
  q.set("tab", tab);
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  return `/reports?${q.toString()}`;
}

export type LinkContext = {
  /** India GST company: GST reports. UAE company: VAT reports. */
  gst: boolean;
  /** The user may open reports. When not, the card opens the matching list screen instead. */
  reports: boolean;
  today: string;
};

/** Where a card goes when it is clicked: the report that shows the same figure. */
export function cardHref(metric: string, ctx: LinkContext, cell?: Pick<StatCell, "from" | "to"> | null): string {
  const m = monthRange(ctx.today);
  const list = (screen: string) => screen; // no report permission: the list screen of the same documents
  switch (metric) {
    case "today_sales": return ctx.reports ? report("sales", ctx.today, ctx.today) : list("/invoices");
    case "month_sales": return ctx.reports ? report("sales", m.from, m.to) : list("/invoices");
    case "today_receipts":
    case "cash_today": return "/receipts";
    case "outstanding_ar": return ctx.reports ? report("due-invoices") : list("/customers");
    case "outstanding_ap": return ctx.reports ? report("due-bills") : list("/vendors");
    case "month_vat": return ctx.reports ? report(ctx.gst ? "gst-sales" : "vat", m.from, m.to) : list("/invoices");
    case "year_sales": return ctx.reports ? report("sales", cell?.from, cell?.to) : list("/invoices");
    case "year_purchases":
    case "month_purchases": return ctx.reports ? report("purchases", cell?.from, cell?.to) : list("/purchases");
    case "overdue_ar": return ctx.reports ? report("due-invoices", undefined, cell?.to) : list("/customers");
    case "overdue_ap": return ctx.reports ? report("due-bills", undefined, cell?.to) : list("/vendors");
    case "gross_profit":
    case "net_profit": return report("pl", cell?.from, cell?.to);
    case "cash_bank":
    case "stock_value": return report("bs", cell?.from, cell?.to);
    default: return "/reports";
  }
}

/** Warning rows open the report that shows the problem. */
export function warningHref(w: Warning, cell: { from: string; to: string; cutoff?: string }): string {
  switch (w.id) {
    case "tb_diff": return report("tb", cell.from, cell.to);
    case "negative_cash": return report("bs", cell.from, cell.to);
    case "over_settled": return report(w.side === "ap" ? "due-bills" : "due-invoices");
    case "overdue_ar": return report("due-invoices", undefined, cell.cutoff);
    case "overdue_ap": return report("due-bills", undefined, cell.cutoff);
    case "negative_stock": return report("stk-summary");
    case "provisional_cost": return report("stk-profit");
    case "large_books": return "/companies";
    case "petty_unposted": return "/expense-entry?tab=petty";
  }
}

/** Natural-balance rows of a Balance Sheet (assets) summed by chart report group. */
export function groupTotal(
  rows: { code: string; type: string; reportGroup?: string | null; balance: number }[],
  groupOf: (row: { code: string; type: string; reportGroup?: string | null }) => string,
  groupId: string,
): { total: number; accounts: number } {
  let total = 0;
  let accounts = 0;
  for (const row of rows) {
    if (groupOf(row) !== groupId) continue;
    total += row.balance;
    accounts += 1;
  }
  return { total: money(total), accounts };
}

export const CASH_GROUP = "asset.current.cash";
export const INVENTORY_GROUP = "asset.current.inventory";
