/** Fix 935: reading the statement file of a bank (Excel or CSV). Every bank writes its own table, so the heading row and the columns are found, not fixed. */
import { money } from "./money.ts";

export type BankField = "date" | "text" | "cheque" | "out" | "in" | "amount" | "side" | "balance";
export type BankColumns = Partial<Record<BankField, number>>;
export type FileLine = { date: string; text: string; chequeNo: string; amount: number; balance: number | null };
export type FileRead = { lines: FileLine[]; problems: Array<{ row: number; why: string }>; closing: number | null; first: string; last: string };

const NAMES: Record<BankField, RegExp[]> = {
  date: [/^(transaction|txn|trans|posting|post|booking|entry)? ?date$/, /^date/, /date$/],
  text: [/^(transaction )?(description|details|particulars|narration|narrative|remarks)/, /(description|details|particulars|narration|narrative|remarks|reference)/],
  cheque: [/^(cheque|check|chq|chqno|instrument)/, /(cheque|chq)/],
  out: [/^(debit|withdrawal|withdrawals|paid out|money out|dr)( amount)?$/, /^(debit|withdrawal|dr)\b/, /(debit|withdraw)/],
  in: [/^(credit|deposit|deposits|paid in|money in|cr)( amount)?$/, /^(credit|deposit|cr)\b/, /(credit|deposit)/],
  amount: [/^(transaction )?amount$/, /amount/],
  side: [/^(dr ?cr|cr ?dr|debit ?credit|credit ?debit|type|transaction type|d c|c d|sign)$/],
  balance: [/^(running |closing |available |ledger )?balance$/, /balance/],
};
const ORDER: BankField[] = ["side", "date", "balance", "cheque", "out", "in", "amount", "text"];
const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function findColumns(head: string[]): BankColumns {
  const names = head.map(norm), out: BankColumns = {}, used = new Set<number>();
  for (const field of ORDER) for (const rule of NAMES[field]) {
    const i = names.findIndex((n, at) => !used.has(at) && rule.test(n));
    if (i >= 0) { out[field] = i; used.add(i); break; }
  }
  return out;
}
export const columnsReady = (c: BankColumns) => c.date !== undefined && (c.amount !== undefined || c.out !== undefined || c.in !== undefined);

/** The heading row (0-based): banks print the name, the account and the period above it. -1 when none is found. */
export function findHeading(rows: string[][]): number {
  let best = -1, most = 0;
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    if ((rows[i] || []).filter(Boolean).length < 3) continue;
    const c = findColumns(rows[i]);
    if (!columnsReady(c)) continue;
    const n = Object.keys(c).length;
    if (n > most) { best = i; most = n; }
  }
  return best;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y: number, m: number, d: number) => {
  const year = y < 100 ? 2000 + y : y, day = new Date(Date.UTC(year, m - 1, d));
  return m >= 1 && m <= 12 && day.getUTCMonth() === m - 1 && year >= 1990 && year <= 2100 ? day.toISOString().slice(0, 10) : "";
};
export function readDate(raw: string, dayFirst: boolean): string {
  const v = raw.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(v);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?!\d)/.exec(v);
  if (m) return dayFirst ? iso(+m[3], +m[2], +m[1]) : iso(+m[3], +m[1], +m[2]);
  m = /^(\d{1,2})[-/. ]?([A-Za-z]{3})[A-Za-z]*[-/., ]*(\d{4}|\d{2})(?!\d)/.exec(v);
  if (m) return iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  m = /^([A-Za-z]{3})[A-Za-z]* (\d{1,2}),? (\d{4})/.exec(v);
  if (m) return iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  // an Excel day number that was not formatted as a date
  if (/^\d{5}(\.\d+)?$/.test(v)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 86400000).toISOString().slice(0, 10);
  return "";
}
/** 03/11 is 3 November, unless a date of the file can only be read the other way round. */
export function isDayFirst(values: string[]): boolean {
  let first = 0, second = 0;
  for (const v of values) { const m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/.exec(v.trim()); if (m) { if (+m[1] > 12) first += 1; if (+m[2] > 12) second += 1; } }
  return first > 0 || second === 0;
}

/** "1,234.50", "(52.50)", "52.50 Dr", "AED 10", "1.234,50". Null = no number there. */
export function readAmount(raw: string): number | null {
  let v = raw.trim();
  if (!v || /^-+$/.test(v)) return null;
  const minus = /^\(.*\)$/.test(v) || /^[^\d]*-/.test(v) || /-$/.test(v) || /\bdr\b\.?$/i.test(v);
  v = v.replace(/[^\d.,]/g, "").replace(/^[.,]+/, "");
  if (!/\d/.test(v)) return null;
  const dot = v.lastIndexOf("."), comma = v.lastIndexOf(",");
  if (comma > dot && v.length - comma - 1 !== 3) v = v.replace(/\./g, "").replace(",", ".");
  else v = v.replace(/,/g, "");
  if ((v.match(/\./g) || []).length > 1) v = v.replace(/\.(?=.*\.)/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? (minus ? -n : n) : null;
}

/** The lines below the heading row. Rows without a date (totals, page texts) are passed over; a dated row that cannot be read is named. */
export function readStatement(rows: string[][], heading: number, c: BankColumns): FileRead {
  const cell = (r: string[], f: BankField) => (c[f] === undefined ? "" : String(r[c[f] as number] ?? "").trim());
  const body = rows.slice(heading + 1);
  const dayFirst = isDayFirst(body.map((r) => cell(r, "date")));
  const lines: FileLine[] = [], problems: FileRead["problems"] = [];
  let unsigned = c.amount !== undefined && c.side === undefined;
  body.forEach((r, i) => {
    const date = readDate(cell(r, "date"), dayFirst);
    if (!date) {
      if (/\d/.test(cell(r, "date")) && (cell(r, "in") || cell(r, "out") || cell(r, "amount"))) problems.push({ row: heading + i + 2, why: `The date "${cell(r, "date")}" is not clear` });
      return;
    }
    const balance = readAmount(cell(r, "balance"));
    const out = readAmount(cell(r, "out")), into = readAmount(cell(r, "in"));
    let amount: number | null = null;
    if (c.out !== undefined || c.in !== undefined) { if (out || into) amount = Math.abs(into || 0) - Math.abs(out || 0); }
    else {
      amount = readAmount(cell(r, "amount"));
      const side = cell(r, "side").toLowerCase();
      if (amount !== null && side) amount = /^(d|w|out)/.test(side) ? -Math.abs(amount) : Math.abs(amount);
      if ((amount ?? 0) < 0 || /[+]|\bcr\b/i.test(cell(r, "amount"))) unsigned = false;
    }
    const text = cell(r, "text").replace(/\s+/g, " ").slice(0, 300);
    if (!amount) {
      // the opening or closing balance row of the bank has no amount
      if (balance === null) problems.push({ row: heading + i + 2, why: "No amount" });
      return;
    }
    lines.push({ date, text, chequeNo: cell(r, "cheque").replace(/^0*$/, "").slice(0, 40), amount: money(amount), balance });
  });
  // the newest line first: turn round, so the last line is the newest
  const newestFirst = lines.length > 1 && (lines[0].date > lines[lines.length - 1].date || (lines[0].date === lines[lines.length - 1].date && steps([...lines].reverse()) > steps(lines)));
  if (newestFirst) lines.reverse();
  // one amount column without any sign: the running balance says what went out
  if (unsigned && lines.length > 1 && lines.every((l) => l.balance !== null)) {
    for (let i = 1; i < lines.length; i++) if (Math.abs(money((lines[i - 1].balance as number) - lines[i].amount) - (lines[i].balance as number)) < 0.006) lines[i].amount = -lines[i].amount;
  }
  const lastLine = lines[lines.length - 1];
  return { lines, problems, closing: lastLine?.balance ?? null, first: lines[0]?.date || "", last: lastLine?.date || "" };
}
/** How often the running balance agrees with the line before it. */
function steps(lines: FileLine[]): number {
  let n = 0;
  for (let i = 1; i < lines.length; i++) if (lines[i].balance !== null && lines[i - 1].balance !== null && Math.abs(money((lines[i - 1].balance as number) + lines[i].amount) - (lines[i].balance as number)) < 0.006) n += 1;
  return n;
}

/** A CSV as rows. The separator is the one most lines agree on. */
export function csvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const sep = [",", ";", "\t"].map((s) => [s, clean.split(/\r?\n/).slice(0, 60).filter((l) => l.split(s).length > 2).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) { if (ch === '"') { if (clean[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else cell += ch; }
    else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (ch === sep) { row.push(cell.trim()); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && clean[i + 1] === "\n") i += 1; row.push(cell.trim()); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows;
}

/** All rows of the file (browser). Many banks give an Excel name to a web page or a CSV, so the content decides, not the name. */
export async function bankFileRows(file: File): Promise<string[][]> {
  if (file.size > 15_000_000) throw new Error("This file is too large. Export one or a few months.");
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const { readExcelRows } = await import("@/lib/excel-rows");
    const sheets = await readExcelRows(file);
    return (sheets.find((s) => findHeading(s.rows) >= 0) || sheets[0]).rows;
  }
  if (head[0] === 0x25 && head[1] === 0x50) throw new Error("This is a PDF. Download the statement from the bank as Excel or CSV.");
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error("This is an old Excel file (.xls). Open it in Excel, save it as .xlsx, and choose it again.");
  const text = await file.text();
  if (/<table/i.test(text)) {
    const page = new DOMParser().parseFromString(text, "text/html");
    return [...page.querySelectorAll("tr")].map((tr) => [...tr.querySelectorAll("td,th")].map((td) => (td.textContent || "").replace(/\s+/g, " ").trim()));
  }
  const rows = csvRows(text);
  if (!rows.some((r) => r.filter(Boolean).length > 2)) throw new Error("No table was found in this file. Use Excel or CSV.");
  return rows;
}
