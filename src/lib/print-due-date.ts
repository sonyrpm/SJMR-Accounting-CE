/**
 * Fix 484: the printed invoice header can show a Due Date row under Date.
 * Display only — this does not change the saved due date (Fix 406) or the e-invoice XML.
 *
 * Default when the Invoice Design tick is unset: On for UAE companies with e-invoicing on
 * (same rule as useEInvoiceOn / Fix 482), Off otherwise. An explicit true/false in
 * invoice_print_opts wins. The option is stored in invoice_print_opts like PO No / Time,
 * so older books keep working without a new settings column.
 */
import { formatDate } from "./utils.ts";
import { normalizeRegime } from "./tax/meta.ts";
import type { InvoicePrintOpts } from "./invoice-theme.ts";

export const DUE_DATE_LABEL = { en: "Due Date", ar: "تاريخ الاستحقاق" } as const;
export const ON_RECEIPT_LABEL = { en: "On Receipt", ar: "عند الاستلام" } as const;

/** Millimetres to reserve in the page plan when a Classic (non-Corporate, non-Trade) header gains the Due Date row. */
export const DUE_DATE_ROW_MM = 8;

export function isUaeEinvoiceOn(settings?: { tax_regime?: string | null; einvoice_enabled?: boolean | null } | null): boolean {
  return Boolean(settings) && normalizeRegime(settings!.tax_regime) === "AE" && settings!.einvoice_enabled === true;
}

/** The Invoice Design "Due Date" tick, including the computed default when the flag is unset. */
export function printDueDateOptionOn(
  opts: Pick<InvoicePrintOpts, "showDueDate">,
  settings?: { tax_regime?: string | null; einvoice_enabled?: boolean | null } | null,
): boolean {
  if (typeof opts.showDueDate === "boolean") return opts.showDueDate;
  return isUaeEinvoiceOn(settings);
}

/** Tax invoices only. Proformas have no saved due_date column, so they never get this row. */
export function printShowsDueDate(
  kind: string,
  opts: Pick<InvoicePrintOpts, "showDueDate">,
  settings?: { tax_regime?: string | null; einvoice_enabled?: boolean | null } | null,
): boolean {
  return kind === "invoice" && printDueDateOptionOn(opts, settings);
}

export type PrintDueDisplay =
  | { kind: "date"; text: string }
  | { kind: "on-receipt" };

function dayOf(value: unknown): string {
  const raw = String(value || "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

/**
 * Later than the invoice date → the date in the same format as Date.
 * Same day, empty, or not later → "On Receipt".
 */
export function printDueDisplay(invoiceDate: unknown, dueDate?: unknown): PrintDueDisplay {
  const invoice = dayOf(invoiceDate);
  const due = dayOf(dueDate);
  if (due && invoice && due > invoice) return { kind: "date", text: formatDate(due) };
  return { kind: "on-receipt" };
}

/** YYYY-MM-DD from a print payload, or empty when missing / not a date. */
export function printDueDateField(value: unknown): string {
  return dayOf(value);
}
