/** Shared document-number policy. Does not read or write the database. */

export type SavedNumber = { no: string; savedAt?: string | number | null; id?: string };

export type DocSeqKind =
  | "invoice"
  | "proforma"
  | "receipt"
  | "creditNote"
  | "purchase"
  | "purchaseOrder"
  | "vendorPayment"
  | "debitNote"
  | "quotation"
  | "journal"
  | "employee"
  | "advance"
  | "payroll"
  | "salaryPayment";

export type DocSeqSpec = {
  kind: DocSeqKind;
  label: string;
  nextField: string;
  prefixField: string;
  defaultPrefix: string;
  legacyWidth: number;
  table: string;
  column: string;
};

/** Independently numbered documents. Customer, vendor and item codes stay on their own counters. */
export const DOC_SEQUENCES: DocSeqSpec[] = [
  { kind: "invoice", label: "Sales invoice", nextField: "next_invoice_no", prefixField: "invoice_prefix", defaultPrefix: "", legacyWidth: 4, table: "invoices", column: "invoice_no" },
  { kind: "proforma", label: "Proforma", nextField: "next_proforma_no", prefixField: "proforma_prefix", defaultPrefix: "PRO/", legacyWidth: 4, table: "proformas", column: "proforma_no" },
  { kind: "creditNote", label: "Credit note", nextField: "next_credit_note_no", prefixField: "credit_note_prefix", defaultPrefix: "CN/", legacyWidth: 4, table: "credit_notes", column: "credit_note_no" },
  { kind: "debitNote", label: "Debit note", nextField: "next_debit_note_no", prefixField: "debit_note_prefix", defaultPrefix: "DN/", legacyWidth: 4, table: "debit_notes", column: "debit_note_no" },
  { kind: "purchase", label: "Purchase bill", nextField: "next_purchase_no", prefixField: "purchase_prefix", defaultPrefix: "PUR/", legacyWidth: 4, table: "purchases", column: "purchase_no" },
  { kind: "purchaseOrder", label: "Purchase order", nextField: "next_purchase_order_no", prefixField: "purchase_order_prefix", defaultPrefix: "PO/", legacyWidth: 4, table: "purchase_orders", column: "po_no" },
  { kind: "receipt", label: "Receipt voucher", nextField: "next_receipt_no", prefixField: "receipt_prefix", defaultPrefix: "RV-", legacyWidth: 5, table: "receipts", column: "receipt_no" },
  { kind: "vendorPayment", label: "Payment voucher", nextField: "next_vendor_payment_no", prefixField: "vendor_payment_prefix", defaultPrefix: "PV/", legacyWidth: 4, table: "vendor_payments", column: "payment_no" },
  { kind: "quotation", label: "Quotation", nextField: "next_quotation_no", prefixField: "quotation_prefix", defaultPrefix: "QT-", legacyWidth: 4, table: "quotations", column: "quotation_no" },
  { kind: "journal", label: "Manual journal", nextField: "next_jv_no", prefixField: "jv_prefix", defaultPrefix: "JV-", legacyWidth: 4, table: "vouchers", column: "jv_no" },
  { kind: "employee", label: "Employee", nextField: "next_employee_no", prefixField: "employee_prefix", defaultPrefix: "EMP/", legacyWidth: 4, table: "employees", column: "employee_code" },
  { kind: "advance", label: "Employee advance", nextField: "next_advance_no", prefixField: "advance_prefix", defaultPrefix: "ADV/", legacyWidth: 4, table: "employee_advances", column: "advance_no" },
  { kind: "payroll", label: "Payroll run", nextField: "next_payroll_no", prefixField: "payroll_prefix", defaultPrefix: "PR/", legacyWidth: 4, table: "payroll_runs", column: "run_no" },
  { kind: "salaryPayment", label: "Salary payment", nextField: "next_emp_payment_no", prefixField: "emp_payment_prefix", defaultPrefix: "EP/", legacyWidth: 4, table: "employee_payments", column: "payment_no" },
];

export const YEARLY_KINDS: DocSeqKind[] = DOC_SEQUENCES.map((row) => row.kind).filter((kind) => kind !== "employee");

export const FY_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function fyStartMonth(fyStart: string): number {
  const match = /^(\d{4})-(\d{2})/.exec(String(fyStart || "").trim());
  if (!match) return 1;
  const month = Number(match[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return 1;
  return month;
}

export function fyStartMonthName(fyStart: string): string {
  return FY_MONTHS[fyStartMonth(fyStart) - 1] || "January";
}

/** January start prints the calendar year. Any later start month prints YYYY-YY, and a date before that month stays in the previous year. */
export function fyLabel(dateISO: string, fyStart: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateISO || "").trim());
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const start = fyStartMonth(fyStart);
  if (start <= 1) return String(year);
  const startYear = month >= start ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

export function resolvePrefix(prefix: string, dateISO: string, fyStart: string): string {
  const raw = String(prefix ?? "");
  if (!raw.includes("{FY}")) return raw;
  return raw.replaceAll("{FY}", fyLabel(dateISO, fyStart));
}

export function yearlyPrefixError(prefixes: Record<string, unknown>): string {
  for (const spec of DOC_SEQUENCES) {
    if (!YEARLY_KINDS.includes(spec.kind)) continue;
    const raw = prefixes[spec.prefixField];
    const prefix = raw == null || String(raw).trim() === "" ? spec.defaultPrefix : String(raw);
    if (!prefix.includes("{FY}")) {
      return `Yearly numbering needs {FY} in the ${spec.label} prefix so numbers stay unique.`;
    }
  }
  return "";
}

const KIND_SET = new Set(DOC_SEQUENCES.map((row) => row.kind));

export function specForKind(kind: string): DocSeqSpec | undefined {
  return DOC_SEQUENCES.find((row) => row.kind === kind);
}

export const VOUCHER_NUMBER_SETTINGS = {
  receipt: { modeField: "receipt_numbering", module: "receipts" },
  vendorPayment: { modeField: "vendor_payment_numbering", module: "vendorPayments" },
} as const;

export function voucherSkipKey(kind: string, prefix: string): string {
  return JSON.stringify([kind, prefix]);
}

/** Fix 929: the highest start number. The counters in the books are whole numbers up to about 2,147 million. */
export const MAX_START_NUMBER = 999_999_999;

/**
 * Fix 929: start numbers, saved as JSON text. A series is one kind of document with one printed prefix,
 * so another prefix, or the next financial year of {FY}, never takes over a start number.
 */
export function parseDocStarts(raw: unknown): Record<string, number> {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw.trim() || "{}");
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, number] => {
    const n = entry[1];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_START_NUMBER) return false;
    try {
      const series: unknown = JSON.parse(entry[0]);
      return Array.isArray(series) && series.length === 2 && KIND_SET.has(series[0] as DocSeqKind) && typeof series[1] === "string" && entry[0] === voucherSkipKey(series[0] as string, series[1]);
    } catch {
      return false;
    }
  }));
}

export function startNumberFor(raw: unknown, kind: string, prefix: string): number {
  return parseDocStarts(raw)[voucherSkipKey(kind, prefix)] ?? 0;
}

/** The saved text with one start number changed. Empty text takes it out. */
export function withStartNumber(raw: unknown, kind: string, prefix: string, text: string): string {
  const key = voucherSkipKey(kind, prefix);
  const others = Object.entries(parseDocStarts(raw)).filter(([name]) => name !== key);
  const typed = String(text ?? "").trim();
  return JSON.stringify(Object.fromEntries(typed ? [...others, [key, Number(typed)]] : others));
}

/** Why a typed start number cannot be used, or "" when it can. `last` is the highest number saved in this series (0 = none). */
export function startNumberProblem(text: string, last: number, lastNo: string): string {
  const typed = String(text ?? "").trim();
  if (!typed) return "";
  const n = Number(typed);
  if (!/^[0-9]+$/.test(typed) || n < 1 || n > MAX_START_NUMBER) return "Type a whole number from 1 to 999999999.";
  if (last > 0 && n <= last) return `${lastNo} is already used, so the start number must be ${last + 1} or higher.`;
  return "";
}

export function nextAfterVoucherSkip(skips: unknown, kind: string, prefix: string): number {
  if (!skips || typeof skips !== "object") return 0;
  const last = (skips as Record<string, unknown>)[voucherSkipKey(kind, prefix)];
  return typeof last === "number" && Number.isSafeInteger(last) && last >= 1 ? last + 1 : 0;
}

export function specForNextField(field: string): DocSeqSpec | undefined {
  return DOC_SEQUENCES.find((row) => row.nextField === field);
}

/** Entire literal prefix, then decimal digits only. A blank prefix matches a fully numeric number. */
export function suffixOf(prefix: string, stored: string): { n: number; width: number } | null {
  const p = String(prefix ?? "");
  const s = String(stored ?? "").trim();
  if (!s) return null;
  if (p && !s.startsWith(p)) return null;
  const rest = p ? s.slice(p.length) : s;
  if (!/^[0-9]+$/.test(rest)) return null;
  if (rest.length > 15) return null;
  const n = Number(rest);
  if (!Number.isSafeInteger(n)) return null;
  return { n, width: rest.length };
}

/** Width is a minimum. 0 means no leading zeros. Extra digits are never cut or padded on the right. */
export function formatDocSequence(prefix: string, n: number, width: number): string {
  const value = Math.max(0, Math.floor(Number(n) || 0));
  const w = Math.max(0, Math.floor(Number(width) || 0));
  const digits = w > 0 ? String(value).padStart(w, "0") : String(value);
  return `${prefix}${digits}`;
}

export function normalizeWidth(raw: unknown): number | "auto" {
  if (raw == null || raw === "" || raw === "auto" || raw === "Auto") return "auto";
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 0 || n > 10) return "auto";
  return n;
}

export function parseDocWidths(raw: unknown): Record<string, number | "auto"> {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return {};
    try {
      parsed = JSON.parse(text);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, number | "auto"> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!KIND_SET.has(key as DocSeqKind)) continue;
    out[key] = normalizeWidth(value);
  }
  return out;
}

export function sanitizeDocWidths(raw: unknown): Record<string, number | "auto"> {
  return parseDocWidths(raw);
}

export function widthFor(raw: unknown, kind: string): number | "auto" {
  const map = parseDocWidths(raw);
  return map[kind] ?? "auto";
}

function timeOf(v: string | number | null | undefined): number {
  if (v == null || v === "") return 0;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}

export function chooseNextSequence(input: {
  prefix: string;
  saved: SavedNumber[];
  counter: number;
  width: number | "auto";
  legacyWidth: number;
  /** Already-tried integer. Used when a concurrent save took the first choice. */
  atLeast?: number;
  /** YEARLY with no saved number for this prefix starts at 1. Omitted and CONTINUOUS keep the counter. */
  mode?: "CONTINUOUS" | "YEARLY";
  /** Fix 929: the first number the user wants in this series; 0 = not set. A saved number is never given again. */
  start?: number;
}): { next: number; formatted: string; widthUsed: number; warning: string; last: number; lastNo: string } {
  const prefix = String(input.prefix ?? "");
  const counter = Math.max(1, Math.floor(Number(input.counter) || 1));
  const matches: Array<{ n: number; width: number; savedAt: number; id: string; no: string }> = [];
  for (const row of input.saved || []) {
    const hit = suffixOf(prefix, row.no);
    if (!hit) continue;
    matches.push({ ...hit, savedAt: timeOf(row.savedAt), id: String(row.id || ""), no: String(row.no).trim() });
  }
  let maxN = 0;
  let found = false;
  for (const row of matches) {
    if (!found || row.n > maxN) {
      maxN = row.n;
      found = true;
    }
  }
  const start = Math.max(0, Math.floor(Number(input.start) || 0));
  const fromSaved = found ? Math.max(maxN + 1, start) : start || (input.mode === "YEARLY" ? 1 : counter);
  // A retained number in this prefix wins. The counter is the configured start
  // only when nothing retained uses the prefix. atLeast is the conflict retry floor.
  let next = fromSaved;
  const floor = Math.floor(Number(input.atLeast) || 0);
  if (floor > next) next = floor;

  const tops = matches.filter((row) => row.n === maxN);
  tops.sort((a, b) => b.savedAt - a.savedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) || (a.no < b.no ? 1 : a.no > b.no ? -1 : 0));
  const newest = tops[0];
  const widths = new Set(tops.map((row) => row.width));
  let warning = "";
  if (found && widths.size > 1 && newest) {
    const shown = [...widths].sort((a, b) => a - b).join(", ");
    warning = `Several saved numbers share ${prefix}${maxN} with different padding (${shown} digits). New documents follow the newest, ${newest.no}. Existing numbers are not changed.`;
  }

  const explicit = normalizeWidth(input.width);
  let widthUsed: number;
  if (explicit !== "auto") widthUsed = explicit;
  else if (newest) widthUsed = newest.width;
  else widthUsed = Math.max(0, Math.min(10, Math.floor(Number(input.legacyWidth) || 0)));

  return {
    next,
    formatted: formatDocSequence(prefix, next, widthUsed),
    widthUsed,
    warning,
    last: maxN,
    lastNo: newest?.no ?? "",
  };
}
