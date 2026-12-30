/**
 * Print, PDF and Excel pack of an India GST report on the Reports screen. The figures come from `gstReports`.
 * Fix 743: the layout comes from the common report platform; the columns are set in Settings > Report design.
 */
import type { gstReports } from "@/lib/server/gst-returns";
import type { ExcelSheet } from "@/lib/report-export";
import type { GstTable } from "@/lib/tax/packs/in/gst-reports";
import { rowsFromGrid, tablePack } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";
import { formatDate } from "@/lib/utils";

export type GstReportsResult = Awaited<ReturnType<typeof gstReports>>;

export const GST_REPORT_TABS = ["gst-sales", "gst-purchases", "gst-rate", "gst-hsn", "gst-gstr1", "gst-gstr3b", "gst-liability", "gst-itc"] as const;
export type GstReportTab = (typeof GST_REPORT_TABS)[number];
export const isGstReportTab = (tab: string): tab is GstReportTab => (GST_REPORT_TABS as readonly string[]).includes(tab);

const COUNT_COLUMNS = ["Documents", "Quantity"];

/** Column ids of each table, in the order the report builder (`gst-reports.ts`) writes its cells. */
const IDS: Record<GstReportTab, readonly string[]> = {
  "gst-sales": ["date", "type", "number", "customer", "gstin", "place", "supply", "taxable", "cgst", "sgst", "igst", "tax", "total"],
  "gst-purchases": ["date", "type", "number", "supplier", "gstin", "supply", "taxable", "cgst", "sgst", "igst", "tax", "total", "itc"],
  "gst-rate": ["rate", "taxable", "cgst", "sgst", "igst", "tax"],
  "gst-hsn": ["hsn", "desc", "unit", "qty", "rate", "taxable", "cgst", "sgst", "igst", "tax", "total"],
  "gst-gstr1": ["section", "docs", "taxable", "cgst", "sgst", "igst", "tax"],
  "gst-gstr3b": ["table", "taxable", "cgst", "sgst", "igst"],
  "gst-liability": ["item", "cgst", "sgst", "igst", "total"],
  "gst-itc": ["date", "type", "number", "supplier", "gstin", "taxable", "cgst", "sgst", "igst", "tax", "allowed"],
};

const META: Record<GstReportTab, { heading: string; file: string; pick: (r: Extract<GstReportsResult, { blocked: false }>["reports"]) => GstTable; note?: string }> = {
  "gst-sales": { heading: "GST sales register", file: "gst-sales-register", pick: (r) => r.salesRegister, note: "Credit notes are shown with a minus sign, so the totals are net." },
  "gst-purchases": { heading: "GST purchase register", file: "gst-purchase-register", pick: (r) => r.purchaseRegister, note: "Debit notes are shown with a minus sign." },
  "gst-rate": { heading: "GST rate-wise summary", file: "gst-rate-summary", pick: (r) => r.rateSummary },
  "gst-hsn": { heading: "HSN / SAC summary", file: "gst-hsn-summary", pick: (r) => r.hsnSummary },
  "gst-gstr1": { heading: "GSTR-1 summary", file: "gstr1-summary", pick: (r) => r.gstr1Summary, note: "The return files themselves are under GST Returns." },
  "gst-gstr3b": { heading: "GSTR-3B summary", file: "gstr3b-summary", pick: (r) => r.gstr3bSummary, note: "The return files themselves are under GST Returns." },
  "gst-liability": { heading: "GST liability", file: "gst-liability", pick: (r) => r.liability, note: "Set-off between IGST, CGST and SGST is applied when you file. The figures here are by component." },
  "gst-itc": { heading: "Input tax credit register", file: "gst-itc-register", pick: (r) => r.itc },
};

/** Counts and quantities print as plain numbers and a rate as a percentage; every other figure stays a money number. */
const shown = (table: GstTable, c: string | number, col: number) =>
  typeof c !== "number" ? c : COUNT_COLUMNS.includes(table.headers[col]) ? String(c) : table.headers[col] === "Rate" ? `${c}%` : c;

/** Screen text of one cell. */
export function gstCellText(table: GstTable, c: string | number, col: number, money: (n: number) => string): string {
  const v = shown(table, c, col);
  return typeof v === "number" ? money(v) : String(v);
}

export function gstPack(tab: GstReportTab, data: GstReportsResult, period: string, currency = "INR", company?: StatementCompany) {
  if (data.blocked) return null;
  const meta = META[tab];
  const table = meta.pick(data.reports);
  const range = period || `${formatDate(data.from)} – ${formatDate(data.to)}`;
  const ids = IDS[tab];
  const rows = rowsFromGrid(ids, table.rows);
  const totals = table.total ? { ...rowsFromGrid(ids, [table.total])[0]!, moneyRole: "total" as const } : null;
  // the printed copy writes a quantity as a plain number and a rate with a % sign; Excel keeps the number
  const printCell: Record<string, (v: string | number | null | undefined) => string | number> = {};
  const plain = (v: string | number | null | undefined) => (typeof v === "number" ? String(v) : v ?? "");
  if (ids.includes("qty")) printCell.qty = plain;
  if (ids.includes("rate")) printCell.rate = (v) => (typeof v === "number" ? `${v}%` : v ?? "");
  const pack = tablePack({
    reportKey: tab,
    title: meta.heading,
    period: range,
    basis: meta.note,
    company: { ...company, company_name: company?.company_name || data.company.name, vat_trn: company?.vat_trn || data.company.gstin, currency },
    currency,
    rows,
    totals,
    tiles: tab === "gst-sales" || tab === "gst-purchases" || tab === "gst-itc" ? [{ label: "Documents", value: String(table.rows.length) }] : undefined,
    notes: data.warnings.length ? data.warnings.map((w) => `Warning: ${w}`) : undefined,
    printCell,
    landscape: ids.length > 8,
    excel: { name: meta.heading, title: meta.heading, subtitle: `${data.company.name} · GSTIN ${data.company.gstin} · ${range}`, file: `${meta.file}-${data.from}-${data.to}.xls` },
  });
  const sheets: ExcelSheet[] = [...pack.sheets];
  if (data.warnings.length) sheets.push({ name: "Warnings", title: "Warnings", headers: ["Warning"], rows: data.warnings.map((w) => [w]) });
  return {
    heading: meta.heading,
    title: `${meta.heading} · ${range}`,
    file: pack.file,
    sheets,
    html: pack.html,
    article: pack.article,
    fullHtml: pack.fullHtml,
    table,
    note: meta.note,
  };
}
