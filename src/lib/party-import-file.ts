import { parseCsv } from "@/lib/csv";
import { normHeader, type PartySide, type RowCheck } from "@/lib/party-import";

/**
 * Fix 829: reading the customer or supplier file for Party import. Every sheet is read (the user picks one), the heading row can be
 * any of the first rows, and each record keeps its real row number in the file so the screen and the report name the same row.
 */

export type SheetRows = { name: string; rows: string[][] };
export type FileRecords = { headers: string[]; records: Record<string, string>[]; fileRows: number[] };

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { text?: unknown; result?: unknown; richText?: { text: string }[]; hyperlink?: unknown; error?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((r) => r.text).join("");
    if (o.result !== undefined) return cellText(o.result);
    if (o.text !== undefined) return cellText(o.text);
    if (o.error !== undefined) return "";
  }
  return String(v);
}

/** All sheets of an .xlsx file, or the one table of a .csv file. Empty rows stay, so row numbers match the file. */
export async function readPartyWorkbook(file: File): Promise<SheetRows[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    const text = await file.text();
    const records = parseCsv(text) as Record<string, string>[];
    const headers = records.length ? Object.keys(records[0]) : [];
    return [{ name: "CSV", rows: [headers, ...records.map((r) => headers.map((h) => String(r[h] ?? "")))] }];
  }
  if (!name.endsWith(".xlsx")) throw new Error("Choose an Excel file (.xlsx) or a CSV file. An old .xls file must be saved as .xlsx first.");
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await file.arrayBuffer());
  const out: SheetRows[] = [];
  book.worksheets.forEach((sheet) => {
    if (sheet.state && sheet.state !== "visible") return;
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row, n) => {
      while (rows.length < n - 1) rows.push([]);
      rows[n - 1] = (row.values as unknown[]).slice(1).map((v) => cellText(v).trim());
    });
    if (rows.some((r) => r.some(Boolean))) out.push({ name: sheet.name, rows });
  });
  if (!out.length) throw new Error("The file has no rows.");
  return out;
}

/** The heading row (1-based) among the first 10 rows that matches the most known field names, else the first filled row. */
export function guessHeaderRow(rows: string[][], known: string[]): number {
  const names = new Set(known.map(normHeader));
  let best = 0, bestHits = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const hits = (rows[i] || []).filter((c) => names.has(normHeader(c))).length;
    if (hits > bestHits) { best = i; bestHits = hits; }
  }
  if (bestHits) return best + 1;
  const first = rows.findIndex((r) => r.some(Boolean));
  return first < 0 ? 1 : first + 1;
}

/** Records under the heading row. A blank heading becomes "Column N", a repeated one gets "(2)"; empty rows are left out. */
export function recordsFrom(rows: string[][], headerRow: number): FileRecords {
  const head = rows[headerRow - 1] || [];
  const width = Math.max(head.length, ...rows.slice(headerRow).map((r) => r.length), 0);
  const seen = new Map<string, number>();
  const headers: string[] = [];
  for (let i = 0; i < width; i++) {
    let h = String(head[i] || "").trim() || `Column ${i + 1}`;
    const times = (seen.get(h.toLowerCase()) || 0) + 1;
    seen.set(h.toLowerCase(), times);
    if (times > 1) h = `${h} (${times})`;
    headers.push(h);
  }
  const records: Record<string, string>[] = [];
  const fileRows: number[] = [];
  rows.slice(headerRow).forEach((r, i) => {
    if (!r.some((c) => String(c || "").trim())) return;
    const rec: Record<string, string> = {};
    headers.forEach((h, j) => {
      const v = String(r[j] ?? "").trim();
      if (v) rec[h] = v;
    });
    records.push(rec);
    fileRows.push(headerRow + i + 1);
  });
  return { headers, records, fileRows };
}

const STATUS_TEXT: Record<RowCheck["status"], string> = {
  new: "New",
  fill: "Fill empty details",
  skip: "Already in the books",
  confirm: "Check: Same or Different",
  problem: "Problem",
  repeated: "Repeated in the file",
};

export function statusText(status: RowCheck["status"]): string {
  return STATUS_TEXT[status];
}

/** The check or import result as an Excel report: one line per file row. */
export async function buildPartyReport(
  side: PartySide,
  lines: { fileRow: number; name: string; status: string; detail: string; match?: string }[],
): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(side === "customer" ? "Customers" : "Suppliers");
  sheet.columns = [
    { header: "Row", key: "row", width: 8 },
    { header: "Name", key: "name", width: 40 },
    { header: "Result", key: "status", width: 26 },
    { header: "Existing party", key: "match", width: 34 },
    { header: "Detail", key: "detail", width: 80 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const l of lines) sheet.addRow({ row: l.fileRow, name: l.name, status: l.status, match: l.match || "", detail: l.detail });
  return new Uint8Array(await book.xlsx.writeBuffer());
}

export function saveBytes(fileName: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
