import { type Analysis, type AnalysisBy, type AnalysisSide } from "@/lib/analysis-report";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Fix 758: print, PDF and Excel of the sales / purchase analysis from the common report platform.
 * Columns, headings, widths and formats are set in Settings > Report design (`analysis-sales`, `analysis-purchases`).
 */
const BY_LABEL: Record<AnalysisSide, Record<AnalysisBy, string>> = {
  sales: { party: "Customer", item: "Item", month: "Month", person: "Sales person" },
  purchases: { party: "Vendor", item: "Item", month: "Month", person: "Sales person" },
};
/** Columns each view can show (the design can hide more). */
const VIEW_COLUMNS: Record<AnalysisBy, readonly string[]> = {
  party: ["rank", "code", "name", "docs", "net", "tax", "total", "notes", "netAfter", "share"],
  item: ["rank", "code", "name", "qty", "docs", "net", "netAfter", "share"],
  month: ["name", "docs", "net", "tax", "total", "notes", "netAfter", "share"],
  person: ["name", "docs", "net", "tax", "total", "notes", "netAfter", "share"],
};

export function analysisTitle(side: AnalysisSide, by: AnalysisBy, top: number): string {
  const what = side === "sales" ? "Sales" : "Purchase";
  const view = by === "party" ? (side === "sales" ? "by customer" : "by vendor") : by === "item" ? "by item" : by === "month" ? "by month" : "by sales person";
  return `${what} analysis ${view}${top > 0 ? ` · Top ${top}` : ""}`;
}

export function analysisReportPack(data: Analysis & { side: AnalysisSide; by: AnalysisBy; from: string; to: string }, currency: string, company: StatementCompany = {}) {
  const title = analysisTitle(data.side, data.by, data.top);
  const rows: TableRow[] = data.rows.map((r) => ({
    rank: r.rank ?? "",
    code: r.code,
    name: r.name,
    docs: r.docs || "",
    qty: r.qty || "",
    net: r.net,
    tax: r.tax,
    total: r.total,
    notes: r.notes ? -r.notes : "",
    netAfter: r.netAfter,
    share: r.share == null ? "" : `${r.share}%`,
  }));
  const totals: TableRow = { name: "Total", docs: data.totals.docs, qty: data.totals.qty || "", net: data.totals.net, tax: data.totals.tax, total: data.totals.total, notes: data.totals.notes ? -data.totals.notes : "", netAfter: data.totals.netAfter, share: "100%" };
  const noteWord = data.side === "sales" ? "credit notes" : "debit notes";
  const pack = tablePack({
    reportKey: data.side === "sales" ? "analysis-sales" : "analysis-purchases",
    title,
    from: data.from,
    to: data.to,
    basis: `Amounts without tax, less ${noteWord} of the same period`,
    company,
    currency,
    labels: { name: BY_LABEL[data.side][data.by] },
    onlyColumns: VIEW_COLUMNS[data.by],
    rows,
    totals,
    tiles: [
      { label: data.side === "sales" ? "Net sales" : "Net purchases", value: data.totals.netAfter, money: true },
      { label: "Documents", value: String(data.totals.docs) },
      { label: data.by === "party" ? (data.side === "sales" ? "Customers" : "Vendors") : data.by === "item" ? "Items" : data.by === "month" ? "Months" : "Sales people", value: String(data.groupCount) },
    ],
    notes: [
      `Documents counted: ${data.side === "sales" ? "invoices" : "purchase bills"} not cancelled, draft, void or reversed. Net = amount without tax after the document discount; the share is the part of the net after ${noteWord}.`,
      ...(data.by === "item" ? ["By item the quantity and amount come from the document lines. The document discount and the notes that belong to no item are shown as their own rows so the total ties to the documents."] : []),
      ...(data.top > 0 && data.groupCount > data.shownCount ? [`Top ${data.top} by net after ${noteWord}; the others are gathered in one row.`] : []),
    ],
    excel: { name: title.slice(0, 31).replace(/[·:]/g, "-"), title, subtitle: `${data.from} to ${data.to} · ${currency}`, file: `${data.side === "sales" ? "sales" : "purchase"}-analysis-${data.by}` },
  });
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
}
