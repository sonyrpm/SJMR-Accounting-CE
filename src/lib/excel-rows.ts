/** The visible sheets of an .xlsx file as plain text rows (browser). */
export type SheetRows = { name: string; rows: string[][] };

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { text?: unknown; result?: unknown; richText?: { text: string }[]; error?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((r) => r.text).join("");
    if (o.result !== undefined) return cellText(o.result);
    if (o.text !== undefined) return cellText(o.text);
    if (o.error !== undefined) return "";
  }
  return String(v);
}

export async function readExcelRows(file: Blob): Promise<SheetRows[]> {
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
