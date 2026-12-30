/**
 * Fix 956 (General companies): a customer who does not pay the tax, with a certificate and the last day it is good for. New sales
 * documents dated within it start with the company's exempt rate; the certificate is kept on the invoice and printed there.
 * Pure: customer form, sales form, POS and the server use the same rules.
 */
import { taxCodeOf, taxCodeProblem, type TaxCodeRow } from "./tax-code.ts";

export type TaxFreeFields = { tax_free?: boolean; tax_free_cert?: string; tax_free_until?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const TAX_FREE_CERT_MAX = 60;

/** What the customer form sends, cleaned, or one plain reason. A customer who pays the tax keeps no certificate. */
export function cleanTaxFree(input: Record<string, unknown>): { ok: true; value: Required<TaxFreeFields> } | { ok: false; error: string } {
  if (input.tax_free !== true) return { ok: true, value: { tax_free: false, tax_free_cert: "", tax_free_until: "" } };
  const cert = String(input.tax_free_cert ?? "").replace(/\s+/g, " ").trim();
  const until = String(input.tax_free_until ?? "").trim();
  if (cert.length > TAX_FREE_CERT_MAX) return { ok: false, error: `The certificate number can have up to ${TAX_FREE_CERT_MAX} letters.` };
  if (until && (!DAY.test(until) || Number.isNaN(Date.parse(until)))) return { ok: false, error: "The last day of the certificate is not a date." };
  return { ok: true, value: { tax_free: true, tax_free_cert: cert, tax_free_until: until } };
}

/** The customer pays no tax on a document of this date (no last day = always). */
export function taxFreeOn(customer: TaxFreeFields | null | undefined, date: string): boolean {
  if (customer?.tax_free !== true) return false;
  return !customer.tax_free_until || !date || date.slice(0, 10) <= customer.tax_free_until;
}

const shown = (iso: string) => (DAY.test(iso) ? iso.split("-").reverse().join("/") : iso);

/** The text kept on the invoice and printed: "No VAT: tax-free customer, certificate 123, valid until 31/12/2027". */
export function taxFreeNote(customer: TaxFreeFields, taxName: string): string {
  return [`No ${taxName}: tax-free customer`, customer.tax_free_cert ? `certificate ${customer.tax_free_cert}` : "", customer.tax_free_until ? `valid until ${shown(customer.tax_free_until)}` : ""].filter(Boolean).join(", ");
}

/** One line for the sales form and POS, or "" for a customer who pays the tax. */
export function taxFreeWord(customer: TaxFreeFields | null | undefined, date: string, taxName: string): string {
  if (customer?.tax_free !== true) return "";
  if (taxFreeOn(customer, date)) return taxFreeNote(customer, taxName);
  return `The certificate of this customer ended on ${shown(customer.tax_free_until || "")}. ${taxName} is added.`;
}

export const NO_EXEMPT_RATE = "This customer pays no tax, but the company has no exempt rate. Add one in Settings > Tax > Rates.";

/** The rate a tax-free document uses: an active exempt rate for sales on that date (else a zero-rated or out-of-scope one). */
export function exemptRateOf<T extends { id: string; rate: number; isActive: boolean }>(rates: T[], date: string): T | undefined {
  const open = rates.filter((r) => r.isActive && Number(r.rate) === 0 && !taxCodeProblem({ ...r, ...taxCodeOf(r as Record<string, unknown>) } as unknown as TaxCodeRow, "sales", date || "2000-01-01"));
  for (const kind of ["exempt", "zero", "out_of_scope"]) {
    const hit = open.find((r) => taxCodeOf(r as Record<string, unknown>).category === kind);
    if (hit) return hit;
  }
  return undefined;
}
