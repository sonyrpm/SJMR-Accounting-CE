/**
 * Fix 743: one builder for the table reports (registers, due lists, Income & expense, account summary, VAT 201 detailed,
 * GST reports). The report gives its rows by column id; the columns, headings, widths, alignment and formats come from
 * Settings > Report design (`REPORT_SETS`), so the screen pack, print, PDF and Excel always show the same columns.
 */
import { activeReportDesign, REPORT_SETS, resolveColumns, type ReportDesign, type ResolvedColumn } from "@/lib/report-design";
import {
  platformArticleHtml,
  platformDocumentHtml,
  type ReportColumn,
  type ReportDocument,
  type ReportRow,
  type ReportSection,
  type ReportTile,
  type StatementCompany,
} from "@/lib/report-platform";
import type { ExcelSheet } from "@/lib/report-export";

export type TableRow = ReportRow;

export type TablePackInput = {
  /** key in REPORT_SETS */
  reportKey: string;
  title: string;
  basis?: string;
  from?: string;
  to?: string;
  period?: string;
  company: StatementCompany;
  currency: string;
  /** headings that depend on the country (tax number, VAT / GST): used only while the company has not renamed the column */
  labels?: Record<string, string>;
  rows: TableRow[];
  totals?: TableRow | null;
  tiles?: ReportTile[];
  chips?: string[];
  notes?: string[];
  sections?: ReportSection[];
  landscape?: boolean;
  /** a conversion for the printed copy only (the Excel file keeps the raw value) */
  printCell?: Record<string, (value: string | number | null | undefined) => string | number>;
  /** Excel file: sheet name, title lines, file name; `lead` columns are always written first when the design does not show them */
  excel: { name: string; title?: string; subtitle?: string; file: string; lead?: Array<{ id: string; label: string }> };
  design?: ReportDesign;
  /** only these column ids can be shown (a report that gives some columns only when asked, like lifetime figures) */
  onlyColumns?: readonly string[];
  /** Fix 824: the report's own column widths (percent of the table), used only where the company has not set a width */
  widths?: Record<string, number>;
};

export type TablePack = {
  title: string;
  file: string;
  sheets: ExcelSheet[];
  html: string;
  article: string;
  fullHtml: string;
  columns: ResolvedColumn[];
};

/** The columns of a report with the headings the country needs and the company's own choices applied. */
export function tableColumns(reportKey: string, design: ReportDesign, labels: Record<string, string> = {}): ResolvedColumn[] {
  const set = REPORT_SETS[reportKey];
  const defs = new Map((set?.columns ?? []).map((d) => [d.id, d]));
  return resolveColumns(reportKey, design).map((col) => {
    const own = defs.get(col.id)?.label;
    return labels[col.id] && col.label === own ? { ...col, label: labels[col.id]! } : col;
  });
}

const toDocColumn = (col: ResolvedColumn): ReportColumn => ({ key: col.id, label: col.label, numeric: col.numeric, width: col.width, align: col.align, fmt: col.fmt });

/** A table section (another table under the main one) that uses the same report's columns. */
export function tableSection(reportKey: string, title: string, rows: TableRow[], totals: TableRow | null | undefined, opts: { design?: ReportDesign; labels?: Record<string, string>; note?: string } = {}): ReportSection {
  const cols = tableColumns(reportKey, opts.design ?? activeReportDesign(), opts.labels);
  return { title, note: opts.note, columns: cols.map(toDocColumn), rows, totals: totals ?? null };
}

const excelType = (col: ResolvedColumn): "date" | "money" | "int" | "text" => (col.fmt === "date" ? "date" : col.fmt === "int" ? "int" : col.numeric ? "money" : "text");

/** Excel sheet of rows by column id: heading rows (`rowKind: "section"`) are left out, subtotal and total rows are bold. */
export function tableSheet(
  columns: ResolvedColumn[],
  rows: TableRow[],
  totals: TableRow | null | undefined,
  head: { name: string; title?: string; subtitle?: string; company?: string; lead?: Array<{ id: string; label: string }> },
): ExcelSheet {
  const lead = (head.lead ?? []).filter((l) => !columns.some((col) => col.id === l.id));
  const all: Array<{ id: string; label: string; type: "date" | "money" | "int" | "text"; align?: ResolvedColumn["align"]; width?: number }> = [
    ...lead.map((l) => ({ id: l.id, label: l.label, type: "text" as const })),
    ...columns.map((col) => ({ id: col.id, label: col.label, type: excelType(col), align: col.align, width: col.width ? Math.max(8, Math.round(col.width * 0.9)) : undefined })),
  ];
  const keep = rows.filter((row) => row.rowKind !== "section");
  const out = [...keep, ...(totals ? [totals] : [])];
  const totalRows = out.flatMap((row, i) => (row === totals || row.rowKind === "subtotal" ? [i] : []));
  return {
    name: head.name.slice(0, 31),
    company: head.company,
    title: head.title,
    subtitle: head.subtitle,
    headers: all.map((a) => a.label),
    rows: out.map((row) => all.map((a) => {
      const v = row[a.id];
      return typeof v === "number" ? v : v == null ? "" : String(v);
    })),
    columns: all.map((a) => ({ fmt: a.type, align: a.type === "text" ? undefined : a.align, width: a.width })),
    totalRows,
  };
}

/** The whole report: print document, screen article and Excel sheet from the same rows. */
export function tablePack(input: TablePackInput): TablePack {
  const design = input.design ?? activeReportDesign();
  const columns = tableColumns(input.reportKey, design, input.labels).filter((col) => !input.onlyColumns || input.onlyColumns.includes(col.id))
    .map((col) => (col.width || !input.widths?.[col.id] ? col : { ...col, width: input.widths[col.id] }));
  const convert = (row: TableRow): TableRow => {
    if (!input.printCell) return row;
    const copy: TableRow = { ...row };
    for (const [id, fn] of Object.entries(input.printCell)) if (id in copy) copy[id] = fn(copy[id]);
    return copy;
  };
  const doc: ReportDocument = {
    title: input.title,
    basis: input.basis ?? "",
    landscape: input.landscape,
    from: input.from,
    to: input.to,
    period: input.period,
    currency: input.currency,
    company: { ...input.company, currency: input.currency },
    columns: columns.map(toDocColumn),
    rows: input.rows.map(convert),
    totals: input.totals ? convert(input.totals) : null,
    tiles: input.tiles,
    chips: input.chips,
    notes: input.notes,
    sections: input.sections,
    reportKey: input.reportKey,
  };
  const article = platformArticleHtml(doc, design, { inlineCss: true });
  const sheet = tableSheet(columns, input.rows, input.totals, {
    name: input.excel.name,
    title: input.excel.title ?? input.title,
    subtitle: input.excel.subtitle ?? input.period,
    company: input.company.company_name,
    lead: input.excel.lead,
  });
  return { title: input.title, file: input.excel.file, sheets: [sheet], html: article, article, fullHtml: platformDocumentHtml(doc, design), columns };
}

/** A table of plain rows (a header list and positional cells, like the GST tables) as rows by column id. */
export function rowsFromGrid(ids: readonly string[], grid: Array<Array<string | number>>): TableRow[] {
  return grid.map((cells) => Object.fromEntries(ids.map((id, i) => [id, cells[i] ?? ""])) as TableRow);
}
