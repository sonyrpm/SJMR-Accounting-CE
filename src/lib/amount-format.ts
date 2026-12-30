/**
 * How amounts are grouped and which currency they carry. A company of India (INR) writes 1,23,456.00 (lakh / crore
 * grouping); every other company keeps the grouping it always had. The currency defaults to the open company's.
 */
import { activeRegime, packMeta } from "./tax/meta.ts";
import { moneyDecimals } from "./money.ts";

export function activeCurrency(): string {
  if (companyCurrency) return companyCurrency;
  try {
    return packMeta(activeRegime()).currency;
  } catch {
    return "AED";
  }
}

/** Locale used to group amounts of a currency. */
export function amountLocale(currency?: string | null): string {
  return String(currency || "").trim().toUpperCase() === "INR" ? "en-IN" : "en-AE";
}

/** 1234567.5 -> "1,234,567.50" (en-AE) or "12,34,567.50" (INR). */
export function formatAmount(n: number | string, currency?: string | null): string {
  const num = typeof n === "string" ? parseFloat(n) : n;
  const d = moneyDecimals();
  return new Intl.NumberFormat(amountLocale(currency ?? activeCurrency()), { minimumFractionDigits: d, maximumFractionDigits: d }).format(Number(num) || 0);
}

/** Decimal places printed on invoices: the company's own choice (0 to 3), else the books' decimals. */
export function invoiceDecimals(chosen: unknown, booksDecimals: unknown = 2): number {
  const pick = (v: unknown) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 3 ? n : null;
  };
  return pick(chosen) ?? pick(booksDecimals) ?? 2;
}

/** An amount as printed on an invoice, with the invoice's own number of decimals. */
export function formatInvoiceAmount(n: number | string, currency: string | null | undefined, decimals: number): string {
  const num = typeof n === "string" ? parseFloat(n) : n;
  return new Intl.NumberFormat(amountLocale(currency), { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Number(num) || 0);
}

/** The window's currency follows the company's own choice (Settings); until one is read, the tax pack's currency. */
let companyCurrency = "";
export function setCompanyCurrency(code: unknown): void {
  companyCurrency = String(code ?? "").trim().toUpperCase();
}
