/** Fix 957: Reports > Tax > "Tax kept back": the totals of the report and its Print / PDF / Excel. The rows come from server/withholding.ts. */
import { money } from "@/lib/money";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";
import { formatDate } from "@/lib/utils";
import { whtText, type WhtSide } from "@/lib/withholding";

export type WhtReportRow = {
  kind: "receipt" | "payment";
  id: string;
  date: string;
  no: string;
  party: string;
  taxNo: string;
  /** Invoice or bill numbers the voucher settled. */
  documents: string;
  /** Everything the voucher settled (cash, discount and tax kept back). */
  settled: number;
  taxId: string;
  tax: string;
  pct: number;
  code: string;
  amount: number;
  cert: string;
  certDate: string;
};
export type WhtBalance = { code: string; name: string; side: WhtSide; balance: number };
export type WhtReport = { from: string; to: string; rows: WhtReportRow[]; balances: WhtBalance[] };

const sideOf = (r: Pick<WhtReportRow, "kind">): WhtSide => (r.kind === "receipt" ? "sales" : "purchases");
export const WHT_SIDE_TITLE: Record<WhtSide, string> = { sales: "Kept back by customers (we claim it)", purchases: "Kept back from vendors (we owe it)" };

/** Rows, total and missing certificates of one side. */
export function whtSide(data: WhtReport, side: WhtSide) {
  const rows = data.rows.filter((r) => sideOf(r) === side);
  return { rows, total: money(rows.reduce((n, r) => n + r.amount, 0)), missing: rows.filter((r) => !r.cert).length };
}

export function withholdingPack(data: WhtReport, currency: string, company: StatementCompany = {}) {
  const rows: TableRow[] = [];
  const tiles: Array<{ label: string; value: number | string; money?: boolean }> = [];
  for (const side of ["sales", "purchases"] as const) {
    const s = whtSide(data, side);
    if (!s.rows.length) continue;
    rows.push({ date: WHT_SIDE_TITLE[side], rowKind: "section" });
    for (const r of s.rows) rows.push({ date: r.date, no: r.no, party: r.party, taxNo: r.taxNo, documents: r.documents, tax: whtText({ name: r.tax, pct: r.pct }), settled: r.settled, amount: r.amount, cert: r.cert, certDate: r.certDate });
    rows.push({ party: `Total · ${s.rows.length}`, amount: s.total, rowKind: "subtotal" });
    tiles.push({ label: side === "sales" ? "Kept back by customers" : "Kept back from vendors", value: s.total, money: true });
    if (side === "sales") tiles.push({ label: "Certificates missing", value: String(s.missing) });
  }
  const title = "Tax kept back";
  const pack = tablePack({
    reportKey: "withholding", title, from: data.from, to: data.to, company, currency, rows, tiles, landscape: true,
    notes: [
      ...data.balances.map((b) => `Account ${b.code} ${b.name}: ${b.side === "sales" ? "still to claim" : "still to pay"} ${b.balance.toFixed(2)} at ${formatDate(data.to)}.`),
      "Settled = cash, discount and tax kept back together. Cheques that were bounced or cancelled are not listed.",
    ],
    excel: { name: title, title, subtitle: `${data.from} to ${data.to} · ${currency}`, file: "tax-kept-back" },
  });
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
}
