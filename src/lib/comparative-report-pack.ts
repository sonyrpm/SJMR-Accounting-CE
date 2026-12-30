import { statementLongDate, type StatementModel } from "@/lib/financial-statement";
import type { CashFlow, ComparativeRow } from "@/lib/comparative-report";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Fix 757: print, PDF and Excel of the comparative statements and the cash flow statement from the common report platform.
 * Columns, headings, widths and formats are set in Settings > Report design (`comparative-pl`, `comparative-bs`, `cash-flow`).
 */
const indent = (depth: number, label: string) => `${"   ".repeat(Math.max(0, depth - 1))}${label}`;
const pctText = (pct: number | null) => (pct == null ? "" : `${pct}%`);

function rowKindOf(kind: ComparativeRow["kind"]): string | undefined {
  if (kind === "section") return "section";
  if (kind === "subtotal" || kind === "total" || kind === "result") return "subtotal";
  return undefined;
}

export type ComparativeKind = "pl" | "bs";

export function comparativePack(
  kind: ComparativeKind,
  rows: ComparativeRow[],
  current: StatementModel,
  previous: StatementModel,
  currency: string,
  company: StatementCompany = {},
) {
  const title = kind === "pl" ? "Comparative Profit and Loss" : "Comparative Balance Sheet";
  const curLabel = columnLabel(kind, current);
  const prevLabel = columnLabel(kind, previous);
  const out: TableRow[] = rows.map((r) => {
    const base: TableRow = { code: r.code, label: indent(r.depth, r.label), current: r.current, previous: r.previous, change: r.change, pct: pctText(r.pct) };
    const rk = rowKindOf(r.kind);
    if (rk) base.rowKind = rk;
    if (r.kind === "total") base.moneyRole = "total";
    return base;
  });
  const net = rows.find((r) => r.key === "net");
  const assets = rows.find((r) => r.key === "asset-total");
  const equity = rows.find((r) => r.key === "equity-total");
  const tiles = kind === "pl"
    ? [
        { label: net && (net.current ?? 0) < 0 ? "Net loss" : "Net profit", value: net?.current ?? 0, money: true },
        { label: "Previous", value: net?.previous ?? 0, money: true },
        { label: "Change", value: net?.change ?? 0, money: true },
      ]
    : [
        { label: "Total assets", value: assets?.current ?? 0, money: true },
        { label: "Total equity", value: equity?.current ?? 0, money: true },
        { label: "Assets change", value: assets?.change ?? 0, money: true },
      ];
  const pack = tablePack({
    reportKey: kind === "pl" ? "comparative-pl" : "comparative-bs",
    title,
    basis: `${curLabel} compared with ${prevLabel}`,
    company,
    currency,
    labels: { current: curLabel, previous: prevLabel },
    rows: out,
    tiles,
    notes: [
      "Both columns come from the posted ledger with the same classification as the Profit and Loss and Balance Sheet reports. Change = current less previous; the percentage is shown when the previous amount is not nil.",
      ...(kind === "bs" ? ["Equity includes the profit or loss posted up to each date and not yet closed into equity."] : []),
    ],
    excel: { name: title.slice(0, 31), title, subtitle: `${curLabel} compared with ${prevLabel} · ${currency}`, file: kind === "pl" ? "comparative-profit-and-loss" : "comparative-balance-sheet" },
  });
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
}

function columnLabel(kind: ComparativeKind, model: StatementModel): string {
  // "For the period 01 January 2026 to 14 December 2026 ..." or "As at 14 December 2026 ..."
  const text = model.periodLabel.split(" · ")[0]!;
  return kind === "pl" ? text.replace(/^For the period /, "") : text.replace(/^As at /, "");
}

export function cashFlowPack(flow: CashFlow, currency: string, company: StatementCompany = {}) {
  const title = "Cash Flow Statement";
  const rows: TableRow[] = flow.rows.map((r) => {
    const base: TableRow = { label: indent(r.depth + (r.kind === "account" ? 1 : 0), r.label), amount: r.amount };
    if (r.kind === "section") base.rowKind = "section";
    else if (r.kind === "subtotal" || r.kind === "total") base.rowKind = "subtotal";
    if (r.kind === "total") base.moneyRole = "total";
    return base;
  });
  const period = `${statementLongDate(flow.from)} to ${statementLongDate(flow.to)}`;
  const pack = tablePack({
    reportKey: "cash-flow",
    title,
    basis: `For the period ${period}`,
    company,
    currency,
    rows,
    tiles: [
      { label: "Operating", value: flow.operating, money: true },
      { label: "Investing", value: flow.investing, money: true },
      { label: "Financing", value: flow.financing, money: true },
      { label: "Net change in cash", value: flow.netChange, money: true },
    ],
    notes: [
      "Indirect method, built from the balance sheet at the start and at the end of the period and the profit of the period. Cash and bank means the accounts in the cash and bank group. Nothing is posted and no balancing entry is added.",
      ...(Math.abs(flow.difference) > 0.009 ? [`The statement does not explain ${flow.difference.toFixed(2)} of the change in cash and bank. Check that the balance sheet balances at both dates.`] : []),
    ],
    excel: { name: title, title, subtitle: `For the period ${period} · ${currency}`, file: "cash-flow-statement" },
  });
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
}
