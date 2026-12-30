import { taxIdLabel } from "@/lib/tax-id-label";
import { formatCurrency } from "@/lib/utils";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { withWait } from "@/lib/wait-note";
import { activeReportDesign, reportUser, type ColFmt, type ReportDesign } from "@/lib/report-design";
import { platformDocumentHtml, type StatementCompany } from "@/lib/report-platform";

export const REPORT_PREVIEW_EVENT = "sjmr-report-preview";
export type ReportPreviewDetail = { title: string; html: string };

export type ExcelCell = string | number | null | undefined;
/** What one Excel column holds (Fix 742): width in characters, format, alignment. Anything not given is worked out from the cells. */
export type ExcelColumn = { width?: number; fmt?: ColFmt; align?: "left" | "right" | "center" };
export type ExcelSheet = {
  name: string;
  title?: string;
  subtitle?: string;
  /** company name, printed above the title */
  company?: string;
  headers: string[];
  rows: ExcelCell[][];
  columns?: ExcelColumn[];
  /** rows (0 = first data row) that are totals: bold with a line above; the usual "Total" rows are found by their text when not given */
  totalRows?: number[];
  /** decimals of the books, for money columns (the design may choose another number) */
  decimals?: number;
};

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

type ExcelLib = typeof import("exceljs");
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const TOTAL_TEXT = /^(grand\s+)?totals?\b|^closing balance|^period total/i;

/** Excel number format of the design: decimals, thousands, negatives, zero. */
export function excelNumberFormat(design: ReportDesign, decimals: number): string {
  const d = design.numbers.decimals === "auto" ? decimals : design.numbers.decimals;
  const core = `${design.numbers.style === "plain" ? "0" : "#,##0"}${d > 0 ? "." + "0".repeat(d) : ""}`;
  const pos = core;
  const neg = design.numbers.negative === "brackets" ? `(${core})` : `-${core}`;
  const zero = design.numbers.zero === "blank" ? "" : design.numbers.zero === "dash" ? '"–"' : core;
  return `${pos};${neg};${zero}`;
}

export function excelDateFormat(design: ReportDesign): string {
  switch (design.numbers.date) {
    case "dmy-short": return "d mmm yyyy";
    case "ymd": return "yyyy-mm-dd";
    case "mdy": return "mm/dd/yyyy";
    default: return "dd/mm/yyyy";
  }
}

/** Builds the workbook (styled by the design). Kept apart from the download so a test can read the result back. */
export function buildExcelBook(ExcelJS: ExcelLib, sheets: ExcelSheet[], opts: { design?: ReportDesign; user?: string } = {}) {
  const design = opts.design ?? activeReportDesign();
  const user = opts.user ?? reportUser();
  const x = design.excel;
  const accent = `FF${design.look.accent.replace("#", "").toUpperCase()}`;
  const book = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = book.addWorksheet((sheet.name || "Sheet").replace(/[\\/*?:[\]]/g, " ").slice(0, 31) || "Sheet");
    const ncols = Math.max(sheet.headers.length, ...sheet.rows.map((r) => r.length), 1);
    if (x.title) {
      if (sheet.company) ws.addRow([sheet.company]).font = { bold: true, size: 13, color: { argb: accent } };
      if (sheet.title) ws.addRow([sheet.title]).font = { bold: true, size: 14 };
      if (sheet.subtitle) ws.addRow([sheet.subtitle]).font = { color: { argb: "FF5C6B75" } };
      if (sheet.company || sheet.title || sheet.subtitle) {
        const stamp = `Printed ${new Date().toLocaleString("en-GB")}${design.header.printedBy && user ? ` by ${user}` : ""}`;
        ws.addRow([stamp]).font = { size: 9, color: { argb: "FF8B97A3" } };
        ws.addRow([]);
      }
    } else {
      if (sheet.title) ws.addRow([sheet.title]).font = { bold: true, size: 14 };
      if (sheet.subtitle) ws.addRow([sheet.subtitle]);
    }
    const headerNo = ws.rowCount + 1;
    // what each column holds
    const types: Array<"date" | "money" | "int" | "text"> = [];
    for (let c = 0; c < ncols; c++) {
      const spec = sheet.columns?.[c];
      const cells = sheet.rows.map((r) => r[c]).filter((v) => v !== "" && v != null);
      const numbers = cells.filter((v): v is number => typeof v === "number");
      const allDays = cells.length > 0 && cells.every((v) => typeof v === "string" && ISO_DAY.test(v));
      let type: "date" | "money" | "int" | "text" = "text";
      if (spec?.fmt === "date" || (!spec?.fmt && allDays)) type = allDays || spec?.fmt === "date" ? "date" : "text";
      else if (spec?.fmt === "money" || spec?.fmt === "number") type = numbers.length ? "money" : "text";
      else if (spec?.fmt === "int") type = numbers.length ? "int" : "text";
      else if (!spec?.fmt && numbers.length && numbers.length === cells.length) type = numbers.every((n) => Number.isInteger(n)) ? "int" : "money";
      types.push(type);
    }
    const headerRow = ws.addRow(sheet.headers);
    headerRow.font = x.header ? { bold: true, color: { argb: "FFFFFFFF" } } : { bold: true };
    if (x.header) {
      headerRow.eachCell((cell, col) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: accent } };
        cell.alignment = { vertical: "middle", horizontal: types[col - 1] === "money" || types[col - 1] === "int" ? "right" : "left", wrapText: true };
      });
      headerRow.height = 20;
    }
    const decimals = sheet.decimals ?? 2;
    const moneyFmt = excelNumberFormat(design, decimals);
    const intFmt = excelNumberFormat({ ...design, numbers: { ...design.numbers, decimals: 0 } }, 0);
    const totalsAt = new Set(sheet.totalRows ?? []);
    sheet.rows.forEach((row, index) => {
      const cells = Array.from({ length: ncols }, (_, c) => {
        const v = row[c];
        if (v == null) return "";
        if (types[c] === "date" && typeof v === "string" && ISO_DAY.test(v)) return new Date(`${v}T00:00:00Z`);
        return v;
      });
      const r = ws.addRow(cells);
      r.eachCell({ includeEmpty: true }, (cell, col) => {
        const type = types[col - 1];
        if (!x.formats) return;
        if (type === "money" && typeof cell.value === "number") cell.numFmt = moneyFmt;
        else if (type === "int" && typeof cell.value === "number") cell.numFmt = intFmt;
        else if (type === "date" && cell.value instanceof Date) cell.numFmt = excelDateFormat(design);
        const align = sheet.columns?.[col - 1]?.align;
        if (align) cell.alignment = { horizontal: align };
      });
      const isTotal = sheet.totalRows ? totalsAt.has(index) : row.some((v) => typeof v === "string" && TOTAL_TEXT.test(v.trim()));
      if (x.totals && isTotal) {
        r.font = { bold: true };
        r.eachCell({ includeEmpty: true }, (cell) => {
          cell.border = { top: { style: "thin", color: { argb: "FF0C1F2E" } } };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F6" } };
        });
      }
    });
    if (x.widths) {
      for (let c = 0; c < ncols; c++) {
        const given = sheet.columns?.[c]?.width;
        let width = given ?? Math.max(String(sheet.headers[c] ?? "").length + 2, 8);
        if (!given) {
          for (const row of sheet.rows) {
            const v = row[c];
            const len = typeof v === "number" ? 16 : String(v ?? "").length;
            if (len + 2 > width) width = len + 2;
          }
          width = Math.min(48, Math.max(8, width));
        }
        ws.getColumn(c + 1).width = width;
      }
    }
    if (x.freeze) ws.views = [{ state: "frozen", ySplit: headerNo, xSplit: 0 }];
    if (x.filter && sheet.rows.length) ws.autoFilter = { from: { row: headerNo, column: 1 }, to: { row: headerNo, column: ncols } };
    ws.pageSetup = {
      paperSize: (design.page.paper === "Letter" ? 1 : 9) as never,
      orientation: ncols > 8 || design.page.orientation === "landscape" ? "landscape" : "portrait",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${headerNo}:${headerNo}`,
    };
  }
  return book;
}

export async function downloadExcel(filename: string, sheets: ExcelSheet[], opts: { design?: ReportDesign; user?: string } = {}) {
  const buf = await withWait("Making the Excel file…", async () => {
    const ExcelJS = (await import("exceljs")).default;
    return buildExcelBook(ExcelJS, sheets, opts).xlsx.writeBuffer();
  });
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf as ArrayBuffer);
  const name = filename.toLowerCase().endsWith(".xlsx") ? filename : `${filename.replace(/\.xls$/i, "")}.xlsx`;
  downloadBlob(name, new Blob([bytes as unknown as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

export const REPORT_PRINT_CSS = `
@font-face { font-family: dirham; src: url("/fonts/dirham.ttf") format("truetype"); font-weight: 400; font-style: normal; unicode-range: U+20C3; }
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
body { margin: 0; color: #14202b; font: 12px/1.4 dirham, "Noto Sans", Arial, Helvetica, sans-serif; }
.report-doc { max-width: 186mm; margin: 0 auto; }
.report-head { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid #14202b; padding-bottom: 10px; margin-bottom: 12px; }
.report-head h1 { margin: 0 0 4px; font-size: 18px; letter-spacing: 0.02em; }
.report-head .sub { margin: 0; color: #5c6b75; font-size: 11px; }
.report-title { margin: 0 0 10px; font-size: 16px; text-align: center; text-transform: uppercase; letter-spacing: 0.08em; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 0 0 12px; }
.kpi { border: 1px solid #c9c2b3; padding: 8px 10px; }
.kpi .l { font-size: 10px; color: #5c6b75; text-transform: uppercase; letter-spacing: 0.06em; }
.kpi .v { font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin: 0 0 16px; }
thead { display: table-header-group; }
tfoot { display: table-row-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { padding: 5px 6px; vertical-align: top; }
th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1.5px solid #14202b; }
td { border-bottom: 1px solid #ddd6c8; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.totals td { font-weight: 700; border-top: 1.5px solid #14202b; border-bottom: 0; }
.box-row { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border-bottom: 1px solid #eee; }
.box-row.total { font-weight: 700; border-top: 1.5px solid #14202b; border-bottom: 0; margin-top: 6px; padding-top: 8px; }
.muted { color: #5c6b75; }
h2 { font-size: 13px; margin: 16px 0 8px; text-transform: uppercase; letter-spacing: 0.06em; }
.foot { margin-top: 18px; font-size: 10px; color: #5c6b75; }
@media print { .no-print { display: none !important; } }
`;

export function htmlEscape(s: string) {
  return s.replace(/&/g, "&" + "amp;").replace(/</g, "&" + "lt;").replace(/>/g, "&" + "gt;");
}

export function reportShell(title: string, companyHtml: string, body: string) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${htmlEscape(title)}</title><style>${REPORT_PRINT_CSS}</style></head><body><div class="report-doc">${companyHtml}<h1 class="report-title">${htmlEscape(title)}</h1>${body}<p class="foot">Printed ${new Date().toLocaleString("en-GB")} · ${htmlEscape(title)}</p></div></body></html>`;
}

/**
 * Fix 746: a report that is not one table (Business Health, Year-End closing, a build sheet) on the common report platform:
 * the colour bar, company block, Printed on / by, title, footer and page numbers of Settings > Report design around the
 * report's own escaped HTML body.
 */
export function reportFrame(
  title: string,
  company: StatementCompany | null | undefined,
  bodyHtml: string,
  opts: { currency?: string; period?: string; basis?: string; landscape?: boolean; design?: ReportDesign } = {},
): string {
  return platformDocumentHtml(
    { title, basis: opts.basis ?? "", period: opts.period, currency: opts.currency, landscape: opts.landscape, company: { ...(company ?? {}), currency: opts.currency }, columns: [], rows: [], bodyHtml },
    opts.design ?? activeReportDesign(),
  );
}

export function companyBlock(s?: {
  company_name?: string;
  address?: string;
  phone?: string;
  vat_trn?: string;
  email?: string;
} | null) {
  if (!s) return "";
  const lines = [s.address, s.phone, s.email, s.vat_trn ? `${taxIdLabel()} ${s.vat_trn}` : ""]
    .filter(Boolean)
    .join(" · ");
  return `<div class="report-head"><div><h1>${htmlEscape(s.company_name || "")}</h1><p class="sub">${htmlEscape(lines)}</p></div></div>`;
}

export function printHtml(title: string, html: string, opts?: { onError?: (message: string) => void }) {
  const tooBig = printSizeVerdict(html);
  if (tooBig) {
    opts?.onError?.(tooBig);
    return;
  }
  void heavyJobBlocked().then((busy) => {
    if (busy) { opts?.onError?.(busy); return; }
    window.dispatchEvent(new CustomEvent<ReportPreviewDetail>(REPORT_PREVIEW_EVENT, { detail: { title, html } }));
  }).catch((err) => opts?.onError?.(err instanceof Error ? err.message : "Could not open report preview."));
}

export function moneyTxt(n: number) {
  return formatCurrency(n);
}
