/**
 * Fix 757: Comparative P&L, Comparative Balance Sheet and Cash flow statement. Pure rules.
 * The statements are the existing ones (`buildProfitAndLoss`, `buildBalanceSheet`), built once for each period; this file
 * only puts the two side by side by row key. The existing P&L and Balance Sheet reports are not changed.
 */
import { money } from "@/lib/money";
import { resolvePlacement } from "@/lib/report-class";
import type { StatementBooks, StatementLine, StatementModel, StatementRow } from "@/lib/financial-statement";

export type CompareMode = "previous" | "year" | "custom";

export type ComparativeRow = {
  key: string;
  kind: StatementRow["kind"];
  code: string;
  label: string;
  depth: number;
  current: number | null;
  previous: number | null;
  change: number | null;
  /** change as a percent of the previous amount; null when the previous amount is nil */
  pct: number | null;
};

function dayNumber(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : NaN;
}
function isoOf(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}
/** The same calendar date one year earlier (29 February becomes 28 February). */
export function yearBefore(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const y = Number(m[1]) - 1;
  const day = m[2] === "02" && m[3] === "29" ? "28" : m[3];
  return `${String(y).padStart(4, "0")}-${m[2]}-${day}`;
}

/** The period to compare with: the same number of days just before `from`, or the same dates one year earlier. */
export function previousRange(from: string, to: string, mode: CompareMode, custom?: { from: string; to: string }): { from: string; to: string } {
  if (mode === "custom" && custom?.from && custom?.to) return { from: custom.from, to: custom.to };
  if (mode === "year") return { from: yearBefore(from), to: yearBefore(to) };
  const a = dayNumber(from);
  const b = dayNumber(to);
  const days = b - a + 1;
  return { from: isoOf(a - days), to: isoOf(a - 1) };
}

export function dayBefore(iso: string): string {
  return isoOf(dayNumber(iso) - 1);
}

function change(current: number | null, previous: number | null): { change: number | null; pct: number | null } {
  if (current == null && previous == null) return { change: null, pct: null };
  const c = money((current ?? 0) - (previous ?? 0));
  const base = previous ?? 0;
  const pct = Math.abs(base) > 0.004 ? Math.round((c / Math.abs(base)) * 1000) / 10 : null;
  return { change: c, pct };
}

/**
 * Put two statements of the same kind side by side. Rows are matched by key (account codes and the fixed total lines). A row that
 * only the other period has is placed after the row that came before it there, so the order stays that of a statement.
 */
export function compareStatements(current: StatementModel, previous: StatementModel): ComparativeRow[] {
  const prevByKey = new Map(previous.rows.map((r) => [r.key, r]));
  const curKeys = new Set(current.rows.map((r) => r.key));
  const insertAfter = new Map<string, StatementRow[]>();
  let anchor = "";
  for (const r of previous.rows) {
    if (curKeys.has(r.key)) {
      anchor = r.key;
      continue;
    }
    if (r.kind === "note" || r.kind === "recon") continue;
    const list = insertAfter.get(anchor) || [];
    list.push(r);
    insertAfter.set(anchor, list);
  }
  const out: ComparativeRow[] = [];
  const add = (cur: StatementRow | undefined, prev: StatementRow | undefined) => {
    const base = (cur || prev)!;
    const c = cur?.amount ?? null;
    const p = prev?.amount ?? null;
    out.push({ key: base.key, kind: base.kind, code: base.accountCode || base.code || "", label: base.label, depth: base.depth, current: c, previous: p, ...change(c, p) });
  };
  for (const r of insertAfter.get("") || []) add(undefined, r);
  for (const r of current.rows) {
    if (r.kind === "note" || r.kind === "recon") continue;
    add(r, prevByKey.get(r.key));
    for (const extra of insertAfter.get(r.key) || []) add(undefined, extra);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Cash flow statement (indirect). Built from the balance sheet at the day before the period, the balance sheet at the end of the
// period and the profit of the period. Nothing is posted and no balancing entry is added: a difference is shown as it is.
// ---------------------------------------------------------------------------------------------------------------------

export type CashFlowRow = { key: string; kind: "section" | "account" | "subtotal" | "total" | "note"; label: string; amount: number | null; depth: number };

export type CashFlow = {
  from: string;
  to: string;
  rows: CashFlowRow[];
  operating: number;
  investing: number;
  financing: number;
  netChange: number;
  opening: number;
  closing: number;
  /** actual change in cash and bank accounts less the change the statement explains: nil when the books balance */
  difference: number;
};

type Group = "cash" | "receivable" | "inventory" | "tax-asset" | "other-asset" | "fixed" | "payable" | "tax-liab" | "other-liab" | "long-liab" | "equity";

const GROUP_LABEL: Record<string, string> = {
  receivable: "Accounts receivable",
  inventory: "Inventory",
  "tax-asset": "Tax receivable",
  "other-asset": "Other current assets",
  payable: "Accounts payable",
  "tax-liab": "Tax payable",
  "other-liab": "Other current liabilities",
};

function groupOf(line: StatementLine, side: "asset" | "liability" | "equity"): Group {
  const placed = resolvePlacement({ code: line.code, type: line.type, reportGroup: line.reportGroup, pnlGroup: line.pnlGroup, retainOverride: Boolean(String(line.pnlGroup || "").trim()) });
  const id = placed.groupId || "";
  if (side === "equity") return "equity";
  if (side === "asset") {
    if (id === "asset.current.cash" || line.accountKind === "cash" || line.accountKind === "bank") return "cash";
    if (placed.section === "asset.noncurrent" || line.accountKind === "fixed-asset") return "fixed";
    if (id === "asset.current.receivable") return "receivable";
    if (id === "asset.current.inventory") return "inventory";
    if (id === "asset.current.tax") return "tax-asset";
    return placed.section === "asset.other" ? "fixed" : "other-asset";
  }
  if (line.accountKind === "loan" || placed.section === "liability.noncurrent") return "long-liab";
  if (id === "liability.current.payable") return "payable";
  if (id === "liability.current.tax") return "tax-liab";
  return "other-liab";
}

function totals(books: StatementBooks): Map<Group, number> {
  const t = new Map<Group, number>();
  const add = (g: Group, v: number) => t.set(g, money((t.get(g) || 0) + v));
  for (const l of books.balance.assets) add(groupOf(l, "asset"), l.balance);
  for (const l of books.balance.liabilities) add(groupOf(l, "liability"), l.balance);
  // equity incl. the profit not yet closed into equity
  t.set("equity", money(books.balance.equityTotal));
  return t;
}

/** Expense accounts that are depreciation or amortisation: added back to the profit. */
export function depreciationOf(period: StatementBooks): number {
  let sum = 0;
  for (const l of [...period.pl.expenses, ...period.trading.cogs]) if (/deprec|amortis|amortiz/i.test(l.name)) sum += l.balance;
  return money(sum);
}

export function buildCashFlow(opening: StatementBooks, closing: StatementBooks, period: StatementBooks): CashFlow {
  const o = totals(opening);
  const c = totals(closing);
  const delta = (g: Group) => money((c.get(g) || 0) - (o.get(g) || 0));
  const netProfit = money(period.pl.net);
  const dep = depreciationOf(period);
  const rows: CashFlowRow[] = [];
  rows.push({ key: "op", kind: "section", label: "Cash flow from operating activities", amount: null, depth: 0 });
  rows.push({ key: "net", kind: "account", label: netProfit < 0 ? "Net loss for the period" : "Net profit for the period", amount: netProfit, depth: 1 });
  if (Math.abs(dep) > 0.004) rows.push({ key: "dep", kind: "account", label: "Add: depreciation and amortisation", amount: dep, depth: 1 });
  let operating = money(netProfit + dep);
  const wc: Array<[Group, number]> = [
    ["receivable", -delta("receivable")],
    ["inventory", -delta("inventory")],
    ["tax-asset", -delta("tax-asset")],
    ["other-asset", -delta("other-asset")],
    ["payable", delta("payable")],
    ["tax-liab", delta("tax-liab")],
    ["other-liab", delta("other-liab")],
  ];
  for (const [g, amount] of wc) {
    if (Math.abs(amount) <= 0.004) continue;
    const isAsset = g === "receivable" || g === "inventory" || g === "tax-asset" || g === "other-asset";
    rows.push({ key: `wc-${g}`, kind: "account", label: `${isAsset ? (amount >= 0 ? "Decrease" : "Increase") : (amount >= 0 ? "Increase" : "Decrease")} in ${GROUP_LABEL[g]!.toLowerCase()}`, amount, depth: 1 });
    operating = money(operating + amount);
  }
  rows.push({ key: "op-total", kind: "subtotal", label: "Net cash from operating activities", amount: operating, depth: 0 });

  rows.push({ key: "inv", kind: "section", label: "Cash flow from investing activities", amount: null, depth: 0 });
  // net non-current assets change = purchases less depreciation, so purchases = change + depreciation
  const purchases = money(delta("fixed") + dep);
  let investing = 0;
  if (Math.abs(purchases) > 0.004) {
    rows.push({ key: "capex", kind: "account", label: purchases >= 0 ? "Purchase of non-current assets" : "Sale of non-current assets", amount: money(-purchases), depth: 1 });
    investing = money(-purchases);
  }
  rows.push({ key: "inv-total", kind: "subtotal", label: "Net cash from investing activities", amount: investing, depth: 0 });

  rows.push({ key: "fin", kind: "section", label: "Cash flow from financing activities", amount: null, depth: 0 });
  const loans = delta("long-liab");
  const otherEquity = money(delta("equity") - netProfit);
  let financing = 0;
  if (Math.abs(loans) > 0.004) {
    rows.push({ key: "loans", kind: "account", label: loans >= 0 ? "Loans and long-term liabilities received" : "Loans and long-term liabilities repaid", amount: loans, depth: 1 });
    financing = money(financing + loans);
  }
  if (Math.abs(otherEquity) > 0.004) {
    rows.push({ key: "equity", kind: "account", label: otherEquity >= 0 ? "Capital introduced and other equity movements" : "Drawings, dividends and other equity movements", amount: otherEquity, depth: 1 });
    financing = money(financing + otherEquity);
  }
  rows.push({ key: "fin-total", kind: "subtotal", label: "Net cash from financing activities", amount: financing, depth: 0 });

  const netChange = money(operating + investing + financing);
  const openingCash = o.get("cash") || 0;
  const closingCash = c.get("cash") || 0;
  rows.push({ key: "net-change", kind: "total", label: "Net increase / (decrease) in cash and bank", amount: netChange, depth: 0 });
  rows.push({ key: "open-cash", kind: "account", label: "Cash and bank at the start of the period", amount: openingCash, depth: 0 });
  rows.push({ key: "close-cash", kind: "total", label: "Cash and bank at the end of the period", amount: closingCash, depth: 0 });
  const difference = money(closingCash - openingCash - netChange);
  if (Math.abs(difference) > 0.009) {
    rows.push({ key: "diff", kind: "note", label: "Not explained by the statement (check that the balance sheet balances at both dates)", amount: difference, depth: 0 });
  }
  return { from: period.from, to: period.to, rows, operating, investing, financing, netChange, opening: openingCash, closing: closingCash, difference };
}
