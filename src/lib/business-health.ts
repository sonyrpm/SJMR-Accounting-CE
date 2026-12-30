import { addDays, monthEnd } from "./dashboard-stats.ts";
import { money } from "./money.ts";

/**
 * Fix 230: the Business Health report (Reports > Business Health).
 * Pure rules only: periods, age bands, working-capital days and the findings. The figures come from `business-health.getBusinessHealth`,
 * which uses the same report code (P&L, Balance Sheet, due lists) as the reports the tiles open, so a tile equals its report.
 * Nothing here writes to the books.
 */

export type PeriodKind = "mtd" | "lastMonth" | "quarter" | "year" | "custom";

export const PERIOD_KINDS: { id: PeriodKind; label: string }[] = [
  { id: "mtd", label: "Month to date" },
  { id: "lastMonth", label: "Last month" },
  { id: "quarter", label: "This quarter" },
  { id: "year", label: "Financial year" },
  { id: "custom", label: "Custom" },
];

export function isPeriodKind(v: unknown): v is PeriodKind {
  return PERIOD_KINDS.some((p) => p.id === v);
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

/** The first day of the month `delta` months from the month of `iso`. */
export function monthStart(iso: string, delta = 0): string {
  const [y, m] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, 1);
}

export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

/** The dates a period kind stands for. `fyFrom` / `fyTo` = the company's financial year that holds today. */
export function periodRange(
  kind: PeriodKind,
  today: string,
  fy: { from: string; to: string },
  custom?: { from?: string; to?: string },
): { from: string; to: string } {
  if (kind === "lastMonth") {
    const from = monthStart(today, -1);
    return { from, to: monthEnd(from) };
  }
  if (kind === "quarter") {
    const [y, m] = parts(today);
    const qStart = Math.floor((m - 1) / 3) * 3 + 1;
    const from = fmt(y, qStart, 1);
    return { from, to: today };
  }
  if (kind === "year") return { from: fy.from, to: today < fy.to ? today : fy.to };
  if (kind === "custom" && custom?.from && custom?.to && ISO.test(custom.from) && ISO.test(custom.to) && custom.from <= custom.to) {
    return { from: custom.from.slice(0, 10), to: custom.to.slice(0, 10) };
  }
  return { from: monthStart(today), to: today };
}

/**
 * The period to compare with. A whole month goes back one month, a part of a month goes back one month for the same days,
 * a quarter goes back one quarter, a year goes back one year, anything else goes back by its own length.
 */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  const startsOnFirst = fd === 1;
  const span = (ty - fy) * 12 + (tm - fm) + 1;
  if (startsOnFirst && span >= 1 && span <= 12) {
    // from the 1st: a month, two months or a quarter go back by their own length; a longer stretch (year to date, a whole
    // year) goes back one year, so the same days of last year are compared
    const shift = span <= 3 ? span : 12;
    const pFrom = monthStart(from, -shift);
    const pLastStart = monthStart(monthStart(to), -shift);
    const wholeLast = to === monthEnd(to);
    const cap = parseInt(monthEnd(pLastStart).slice(8, 10), 10);
    const pTo = wholeLast ? monthEnd(pLastStart) : fmt(parts(pLastStart)[0], parts(pLastStart)[1], Math.min(td, cap));
    return { from: pFrom, to: pTo };
  }
  const len = daysBetween(from, to) + 1;
  return { from: addDays(from, -len), to: addDays(from, -1) };
}

export type MonthSlot = { key: string; label: string; from: string; to: string };

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The `count` calendar months that end with the month of `to`; the last one stops at `to`. */
export function trendMonths(to: string, count = 6): MonthSlot[] {
  const out: MonthSlot[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const from = monthStart(to, -i);
    const end = i === 0 ? to : monthEnd(from);
    const [, m] = parts(from);
    out.push({ key: from.slice(0, 7), label: MONTH_NAMES[m - 1] + (i === 0 && end !== monthEnd(end) ? "*" : ""), from, to: end });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Age bands. ACC stores no due date, so "age" is the days since the document date, as in the dashboard's overdue cards.
// ---------------------------------------------------------------------------------------------------------------------

export const BAND_LIMITS = [30, 60, 90] as const;
export const BAND_LABELS = ["0–30 days", "31–60 days", "61–90 days", "90+ days"] as const;

/** Fix 406: `dueDate` (when known) decides "overdue"; without it a document is overdue after the first band (30 days), as before. */
export type AgeDoc = { date: string; outstanding: number; partyId: string; partyName: string; dueDate?: string | null };

export type AgeTop = { partyId: string; name: string; amount: number; oldestDays: number };

export type Ageing = {
  total: number;
  bands: { label: string; amount: number; count: number }[];
  /** Everything older than the first band. */
  overdue: number;
  overdueCount: number;
  overduePct: number;
  /** Over 90 days. */
  oldest: number;
  top: AgeTop[];
  /** Parties that are not in `top`. */
  others: { count: number; amount: number };
  docCount: number;
};

export function bandOf(days: number): number {
  if (days <= BAND_LIMITS[0]) return 0;
  if (days <= BAND_LIMITS[1]) return 1;
  if (days <= BAND_LIMITS[2]) return 2;
  return 3;
}

/**
 * Open documents grouped in four age bands. `top` lists the parties with the largest amount that is past the first band
 * (for payables: the largest balances, `topBy = "balance"`).
 */
export function ageBands(docs: AgeDoc[], asOf: string, opts: { topN?: number; topBy?: "overdue" | "balance" } = {}): Ageing {
  const topN = opts.topN ?? 4;
  const bands = BAND_LABELS.map((label) => ({ label: label as string, amount: 0, count: 0 }));
  const byParty = new Map<string, { name: string; balance: number; overdue: number; oldest: number }>();
  let total = 0;
  let overdue = 0;
  let overdueCount = 0;
  let docCount = 0;
  for (const d of docs) {
    const amount = money(d.outstanding);
    if (amount <= 0.004) continue;
    const days = Math.max(0, daysBetween(d.date, asOf));
    const b = bandOf(days);
    bands[b].amount = money(bands[b].amount + amount);
    bands[b].count += 1;
    total = money(total + amount);
    docCount += 1;
    const late = d.dueDate ? String(d.dueDate).slice(0, 10) < asOf : b > 0;
    if (late) {
      overdue = money(overdue + amount);
      overdueCount += 1;
    }
    const p = byParty.get(d.partyId) || { name: d.partyName, balance: 0, overdue: 0, oldest: 0 };
    p.balance = money(p.balance + amount);
    if (late) p.overdue = money(p.overdue + amount);
    p.oldest = Math.max(p.oldest, days);
    byParty.set(d.partyId, p);
  }
  const key = opts.topBy === "balance" ? "balance" : "overdue";
  const ranked = [...byParty.entries()]
    .filter(([, p]) => p[key] > 0.004)
    .sort((a, b) => b[1][key] - a[1][key] || a[1].name.localeCompare(b[1].name));
  const top = ranked.slice(0, topN).map(([partyId, p]) => ({ partyId, name: p.name, amount: p[key], oldestDays: p.oldest }));
  const rest = ranked.slice(topN);
  return {
    total,
    bands,
    overdue,
    overdueCount,
    overduePct: total > 0 ? Math.round((overdue / total) * 1000) / 10 : 0,
    oldest: bands[3].amount,
    top,
    others: { count: rest.length, amount: money(rest.reduce((s, [, p]) => s + p[key], 0)) },
    docCount,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Working capital
// ---------------------------------------------------------------------------------------------------------------------

export type WorkingCapitalInput = {
  receivables: number;
  payables: number;
  inventory: number;
  /** Customer invoices and supplier bills (both with tax, like the balances) and cost of sales over the last `windowDays` days. */
  sales: number;
  purchases: number;
  cogs: number;
  /** Cost of sales plus expenses over the same days (what the business spends). */
  costs: number;
  windowDays: number;
  cash: number;
  currentAssets: number;
  currentLiabilities: number;
};

export type WorkingCapital = {
  /** null = not worked out (no sales / no cost in the window). */
  dso: number | null;
  dpo: number | null;
  dio: number | null;
  ccc: number | null;
  currentRatio: number | null;
  cashCoverDays: number | null;
  /** DSO minus DPO: positive = customers take longer to pay than the business takes to pay suppliers. */
  gap: number | null;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

export function workingCapital(i: WorkingCapitalInput): WorkingCapital {
  const days = Math.max(1, i.windowDays);
  const dso = i.sales > 0.004 ? round1((i.receivables / i.sales) * days) : null;
  const dpo = i.purchases > 0.004 ? round1((i.payables / i.purchases) * days) : null;
  const dio = i.cogs > 0.004 ? round1((i.inventory / i.cogs) * days) : null;
  const ccc = dso !== null && dpo !== null && dio !== null ? round1(dio + dso - dpo) : null;
  const currentRatio = i.currentLiabilities > 0.004 ? round1(i.currentAssets / i.currentLiabilities) : null;
  const perDay = i.costs / days;
  const cashCoverDays = perDay > 0.004 ? Math.max(0, Math.round(i.cash / perDay)) : null;
  return { dso, dpo, dio, ccc, currentRatio, cashCoverDays, gap: dso !== null && dpo !== null ? round1(dso - dpo) : null };
}

// ---------------------------------------------------------------------------------------------------------------------
// Findings: fixed rules on the company's own figures. Each carries the numbers that triggered it.
// ---------------------------------------------------------------------------------------------------------------------

export type Thresholds = {
  /** A fall of the gross margin (percentage points) that is worth a finding. */
  marginDropPts: number;
  /** Share of receivables older than the first band that is worth a finding (percent). */
  overduePct: number;
  /** Days without a sale before stock counts as slow. */
  slowDays: number;
  /** Share of stock value that is slow before it is a finding (percent). */
  slowPct: number;
  /** Current ratio below this is a finding. */
  minCurrentRatio: number;
  /** Cash that covers fewer days of costs than this is a finding. */
  minCoverDays: number;
  /** Customers pay later than this many days. */
  maxDso: number;
};

export const DEFAULT_THRESHOLDS: Thresholds = {
  marginDropPts: 2,
  overduePct: 30,
  slowDays: 90,
  slowPct: 10,
  minCurrentRatio: 1.2,
  minCoverDays: 15,
  maxDso: 45,
};

export type FindingId =
  | "margin_fell"
  | "loss"
  | "profit_lagging"
  | "receivables_overdue"
  | "receivables_concentrated"
  | "payables_old"
  | "slow_stock"
  | "provisional_cost"
  | "negative_stock"
  | "low_cash"
  | "current_ratio"
  | "slow_collection"
  | "customers_finance"
  | "unscheduled_bills"
  | "tb_diff"
  | "books_ok";

export type FindingLevel = "bad" | "warn" | "info" | "ok";

export type Finding = {
  id: FindingId;
  level: FindingLevel;
  title: string;
  text: string;
  /** Short facts shown under the text. */
  evidence: string[];
  /** Where the proof is: a report key the page turns into a link. */
  link: "pl" | "sales" | "cust-ageing" | "supp-ageing" | "stock" | "stock-shortage" | "bs" | "tb" | "logs" | "";
};

export type HealthFigures = {
  netSales: number;
  prevNetSales: number | null;
  cogs: number;
  prevCogs: number | null;
  grossMargin: number | null;
  prevGrossMargin: number | null;
  netProfit: number;
  prevNetProfit: number | null;
  cash: number;
  receivables: Ageing;
  payables: Ageing;
  inventory: number;
  slowStockValue: number;
  slowStockItems: number;
  provisionalItems: number;
  negativeStockItems: number;
  unscheduledBills: number;
  unscheduledBillsAmount: number;
  wc: WorkingCapital;
  tbDifference: number;
  auditorErrors: number | null;
};

export type TextTools = { amount: (n: number) => string };

const pctChange = (now: number, prev: number | null) => (prev && Math.abs(prev) > 0.004 ? Math.round(((now - prev) / Math.abs(prev)) * 1000) / 10 : null);

export function marginOf(sales: number, gross: number): number | null {
  return Math.abs(sales) > 0.004 ? Math.round((gross / sales) * 1000) / 10 : null;
}

export function buildFindings(f: HealthFigures, t: Thresholds = DEFAULT_THRESHOLDS, tools: TextTools = { amount: (n) => String(money(n)) }): Finding[] {
  const out: Finding[] = [];
  const a = tools.amount;
  const salesChange = pctChange(f.netSales, f.prevNetSales);
  const cogsChange = pctChange(f.cogs, f.prevCogs);

  if (f.tbDifference > 0.009) {
    out.push({ id: "tb_diff", level: "bad", title: "The Trial Balance does not balance", text: `Debit and credit differ by ${a(f.tbDifference)}. Figures on this page cannot be trusted until this is fixed.`, evidence: [`Difference ${a(f.tbDifference)}`], link: "tb" });
  }
  if (f.netProfit < -0.004) {
    out.push({ id: "loss", level: "bad", title: "The period shows a loss", text: `Net result is ${a(f.netProfit)}. Look at the biggest expense accounts and at the margin.`, evidence: [`Net sales ${a(f.netSales)}`, `Net result ${a(f.netProfit)}`], link: "pl" });
  }
  if (f.grossMargin !== null && f.prevGrossMargin !== null && f.prevGrossMargin - f.grossMargin >= t.marginDropPts) {
    const drop = Math.round((f.prevGrossMargin - f.grossMargin) * 10) / 10;
    const grew = salesChange !== null && salesChange > 0;
    out.push({
      id: "margin_fell",
      level: "warn",
      title: grew ? "Margin fell while sales grew" : "Gross margin fell",
      text: `Gross margin went from ${f.prevGrossMargin.toFixed(1)}% to ${f.grossMargin.toFixed(1)}%.${cogsChange !== null && salesChange !== null ? ` Cost of sales ${cogsChange >= 0 ? "rose" : "fell"} ${Math.abs(cogsChange)}%, sales ${salesChange >= 0 ? "rose" : "fell"} ${Math.abs(salesChange)}%.` : ""} Check selling prices, discounts and recent purchase costs.`,
      evidence: [salesChange !== null ? `Sales ${salesChange >= 0 ? "+" : "−"}${Math.abs(salesChange)}%` : "", cogsChange !== null ? `Cost of sales ${cogsChange >= 0 ? "+" : "−"}${Math.abs(cogsChange)}%` : "", `Margin −${drop} pts`].filter(Boolean),
      link: "pl",
    });
  } else if (salesChange !== null && salesChange >= 5 && f.prevNetProfit !== null && f.prevNetProfit > 0.004) {
    const profitChange = pctChange(f.netProfit, f.prevNetProfit);
    if (profitChange !== null && profitChange < salesChange / 2) {
      out.push({
        id: "profit_lagging",
        level: "warn",
        title: "Profit is not growing as fast as sales",
        text: `Sales ${salesChange >= 0 ? "rose" : "fell"} ${Math.abs(salesChange)}% but net profit changed ${profitChange >= 0 ? "+" : "−"}${Math.abs(profitChange)}%. Expenses may be growing with sales.`,
        evidence: [`Sales +${salesChange}%`, `Net profit ${profitChange >= 0 ? "+" : "−"}${Math.abs(profitChange)}%`],
        link: "pl",
      });
    }
  }
  const r = f.receivables;
  if (r.total > 0.004 && r.overduePct >= t.overduePct) {
    const two = r.top.slice(0, 2);
    const twoSum = money(two.reduce((s, x) => s + x.amount, 0));
    const share = r.overdue > 0 ? Math.round((twoSum / r.overdue) * 100) : 0;
    out.push({
      id: "receivables_overdue",
      level: "warn",
      title: `${Math.round(r.overduePct)}% of receivables is older than ${BAND_LIMITS[0]} days`,
      text: `${a(r.overdue)} of ${a(r.total)} is past ${BAND_LIMITS[0]} days.${two.length === 2 && share >= 50 ? ` Two customers hold ${share}% of it. Start with ${two[0].name} (${two[0].oldestDays} days) and ${two[1].name} (${two[1].oldestDays} days).` : two.length ? ` Start with ${two[0].name} (${two[0].oldestDays} days).` : ""}`,
      evidence: [`${a(r.overdue)} of ${a(r.total)}`, `${r.overdueCount} invoices`],
      link: "cust-ageing",
    });
  }
  if (f.wc.dso !== null && f.wc.dso > t.maxDso) {
    out.push({ id: "slow_collection", level: "warn", title: "Customers take long to pay", text: `Customers pay in ${f.wc.dso} days on average (limit ${t.maxDso}). Cash is tied up in unpaid invoices.`, evidence: [`Days to collect ${f.wc.dso}`], link: "cust-ageing" });
  } else if (f.wc.gap !== null && f.wc.gap >= 7 && f.wc.dpo !== null) {
    out.push({ id: "customers_finance", level: "info", title: "The business is financing its customers", text: `Customers pay in ${f.wc.dso} days; you pay suppliers in ${f.wc.dpo}. That ${f.wc.gap}-day gap has to be covered by your own cash.`, evidence: [`Customers ${f.wc.dso} d`, `Suppliers ${f.wc.dpo} d`], link: "cust-ageing" });
  }
  if (f.payables.oldest > 0.004) {
    out.push({ id: "payables_old", level: "info", title: "Some supplier bills are older than 90 days", text: `${a(f.payables.oldest)} is owed on bills older than 90 days. Pay or query them before the supplier does.`, evidence: [`${a(f.payables.oldest)} over 90 days`], link: "supp-ageing" });
  }
  if (f.inventory > 0.004 && f.slowStockValue > 0.004 && (f.slowStockValue / f.inventory) * 100 >= t.slowPct) {
    const share = Math.round((f.slowStockValue / f.inventory) * 100);
    out.push({ id: "slow_stock", level: "warn", title: `${share}% of stock has not sold in ${t.slowDays} days`, text: `${countOf(f.slowStockItems, "item")} worth ${a(f.slowStockValue)} at cost. Consider a discount, a return to the supplier, or stop re-ordering.`, evidence: [`${a(f.slowStockValue)} of ${a(f.inventory)}`, countOf(f.slowStockItems, "item")], link: "stock" });
  }
  if (f.provisionalItems > 0) {
    out.push({ id: "provisional_cost", level: "info", title: `Gross profit may change: ${f.provisionalItems} ${f.provisionalItems === 1 ? "item uses" : "items use"} a provisional cost`, text: "They were sold before the purchase was entered. When the purchase is saved, the cost of sales is corrected. The margin here is shown as it stands today.", evidence: ["Needs review", countOf(f.provisionalItems, "item")], link: "stock-shortage" });
  }
  if (f.negativeStockItems > 0) {
    out.push({ id: "negative_stock", level: "warn", title: `${f.negativeStockItems} ${f.negativeStockItems === 1 ? "item has" : "items have"} negative stock`, text: "More was sold than was received. Cost of sales for these items is an estimate until the stock is corrected.", evidence: [countOf(f.negativeStockItems, "item")], link: "stock" });
  }
  if (f.wc.cashCoverDays !== null && f.wc.cashCoverDays < t.minCoverDays) {
    out.push({ id: "low_cash", level: "warn", title: "Cash covers only a few days of costs", text: `Cash and bank of ${a(f.cash)} covers about ${f.wc.cashCoverDays} days of costs.`, evidence: [`${f.wc.cashCoverDays} days`, `Cash ${a(f.cash)}`], link: "bs" });
  }
  if (f.wc.currentRatio !== null && f.wc.currentRatio < t.minCurrentRatio) {
    out.push({ id: "current_ratio", level: "warn", title: "Short-term debts are close to short-term assets", text: `Current assets are ${f.wc.currentRatio} times current liabilities (a common minimum is ${t.minCurrentRatio}).`, evidence: [`Current ratio ${f.wc.currentRatio}`], link: "bs" });
  }
  if (f.unscheduledBills > 0 && f.unscheduledBillsAmount > f.cash && f.cash >= 0) {
    out.push({ id: "unscheduled_bills", level: "warn", title: "Open bills are more than the cash in the bank", text: `${f.unscheduledBills} open ${f.unscheduledBills === 1 ? "bill" : "bills"} come to ${a(f.unscheduledBillsAmount)} against cash of ${a(f.cash)}. Check their due dates and plan which ones to pay first.`, evidence: [`Bills ${a(f.unscheduledBillsAmount)}`, `Cash ${a(f.cash)}`], link: "supp-ageing" });
  }
  if (!out.some((x) => x.level === "bad" || x.level === "warn")) {
    out.push({ id: "books_ok", level: "ok", title: "Nothing needs attention", text: "No rule found a problem in this period.", evidence: [], link: "" });
  } else if (f.tbDifference <= 0.009 && (f.auditorErrors === null || f.auditorErrors === 0)) {
    out.push({ id: "books_ok", level: "ok", title: "Books are in good order", text: "The Trial Balance is in balance.", evidence: ["Trial balance 0.00"], link: "tb" });
  }
  const rank: Record<FindingLevel, number> = { bad: 0, warn: 1, info: 2, ok: 3 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

export type Verdict = { headline: string; text: string; level: "bad" | "warn" | "ok"; watch: number; review: number; healthy: number };

/** One sentence for the top of the page, built from the same figures and findings. */
export function verdictOf(f: HealthFigures, findings: Finding[], tools: TextTools = { amount: (n) => String(money(n)) }): Verdict {
  const bad = findings.filter((x) => x.level === "bad").length;
  const watch = findings.filter((x) => x.level === "warn").length;
  const review = findings.filter((x) => x.level === "info").length;
  const sales = pctChange(f.netSales, f.prevNetSales);
  const profitable = f.netProfit > 0.004;
  const growing = sales !== null && sales > 0;
  const parts: string[] = [];
  if (sales !== null) parts.push(`Sales ${sales >= 0 ? "are up" : "are down"} ${Math.abs(sales)}%`);
  if (f.grossMargin !== null && f.prevGrossMargin !== null && Math.abs(f.grossMargin - f.prevGrossMargin) >= 0.5) {
    parts.push(`gross margin ${f.grossMargin < f.prevGrossMargin ? "fell" : "rose"} ${Math.abs(Math.round((f.grossMargin - f.prevGrossMargin) * 10) / 10)} points`);
  }
  if (f.receivables.overdue > 0.004) parts.push(`${Math.round(f.receivables.overduePct)}% of customer balances is older than ${BAND_LIMITS[0]} days`);
  if (f.wc.cashCoverDays !== null) parts.push(`cash covers ${f.wc.cashCoverDays} days of costs`);
  let headline: string;
  let level: Verdict["level"] = "ok";
  if (bad > 0) {
    headline = findings.find((x) => x.level === "bad")!.title + ".";
    level = "bad";
  } else if (watch > 0) {
    level = "warn";
    headline = growing && profitable ? "Sales are growing, but some figures need attention." : profitable ? "The business is profitable, but some figures need attention." : "Some figures need attention.";
    if (growing && f.grossMargin !== null && f.prevGrossMargin !== null && f.grossMargin < f.prevGrossMargin && f.receivables.overduePct >= DEFAULT_THRESHOLDS.overduePct) headline = "Sales are growing, but profit and collections are not keeping pace.";
  } else {
    headline = profitable ? "The business is in good shape this period." : "Nothing needs attention this period.";
  }
  const text = parts.length ? `${parts.join(", ")}.`.replace(/^./, (c) => c.toUpperCase()) : "Not enough figures for a comparison yet.";
  void tools;
  return { headline, text, level, watch: watch + bad, review, healthy: findings.filter((x) => x.level === "ok").length + (bad + watch === 0 ? 1 : 0) };
}

// ---------------------------------------------------------------------------------------------------------------------
/** "1 item" / "2 items". */
export function countOf(n: number, one: string, many: string = one + "s"): string {
  return `${n} ${n === 1 ? one : many}`;
}

// The next 30 days from recorded items only
// ---------------------------------------------------------------------------------------------------------------------

export type OutlookItem = { date: string; amount: number; party: string };

export type Outlook = {
  from: string;
  to: string;
  cash: number;
  payable: OutlookItem[];
  receivable: OutlookItem[];
  payableTotal: number;
  receivableTotal: number;
  /** cash − payable cheques + receivable cheques */
  position: number;
  /** Open bills with no payment date, and what paying all of them would leave. */
  unscheduledCount: number;
  unscheduledAmount: number;
  ifAllBillsPaid: number;
  overdueReceivables: number;
};

export function buildOutlook(
  today: string,
  cash: number,
  payable: OutlookItem[],
  receivable: OutlookItem[],
  unscheduled: { count: number; amount: number },
  overdueReceivables: number,
  days = 30,
): Outlook {
  const to = addDays(today, days);
  const inRange = (i: OutlookItem) => i.date >= today && i.date <= to;
  const p = payable.filter(inRange).sort((a, b) => a.date.localeCompare(b.date));
  const r = receivable.filter(inRange).sort((a, b) => a.date.localeCompare(b.date));
  const payableTotal = money(p.reduce((s, x) => s + x.amount, 0));
  const receivableTotal = money(r.reduce((s, x) => s + x.amount, 0));
  return {
    from: today,
    to,
    cash: money(cash),
    payable: p,
    receivable: r,
    payableTotal,
    receivableTotal,
    position: money(cash - payableTotal + receivableTotal),
    unscheduledCount: unscheduled.count,
    unscheduledAmount: money(unscheduled.amount),
    ifAllBillsPaid: money(cash - unscheduled.amount),
    overdueReceivables: money(overdueReceivables),
  };
}

/** Status of a tile: "ok", "warn" or "none" (not judged). */
export function tileStatus(id: string, f: HealthFigures, t: Thresholds = DEFAULT_THRESHOLDS): "ok" | "warn" | "none" {
  switch (id) {
    case "gross":
      return f.grossMargin !== null && f.prevGrossMargin !== null && f.prevGrossMargin - f.grossMargin >= t.marginDropPts ? "warn" : "ok";
    case "net":
      return f.netProfit < -0.004 ? "warn" : "ok";
    case "cash":
      return f.wc.cashCoverDays !== null && f.wc.cashCoverDays < t.minCoverDays ? "warn" : "ok";
    case "ar":
      return f.receivables.total > 0.004 && f.receivables.overduePct >= t.overduePct ? "warn" : "ok";
    case "ap":
      return f.payables.oldest > 0.004 ? "warn" : "ok";
    case "stock":
      return f.inventory > 0.004 && (f.slowStockValue / f.inventory) * 100 >= t.slowPct ? "warn" : "ok";
    default:
      return "ok";
  }
}

export function changeText(now: number, prev: number | null): { pct: number | null; dir: "up" | "down" | "flat" } {
  const p = pctChange(now, prev);
  if (p === null) return { pct: null, dir: "flat" };
  return { pct: p, dir: p > 0.05 ? "up" : p < -0.05 ? "down" : "flat" };
}
