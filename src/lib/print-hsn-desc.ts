/**
 * Fix 482: when a printed sheet already has an HSN / HS-code column, the same code is not repeated in the description.
 * When UAE e-invoicing is on (settings.einvoice_enabled, same rule as useEInvoiceOn), sales documents print that column
 * automatically in every Classic layout, even if the design hid it or never had one, and the description never carries
 * the suffix. Fix 892: "HSN/SAC" is an India GST text, so a UAE or General print never adds it after the item name, also with
 * e-invoicing off and no code column. Display only: saved line text and the e-invoice file are not changed.
 */
import { parsePrintOpts, type InvoicePrintOpts, type PrintLine } from "./invoice-theme.ts";
import { normalizeRegime } from "./tax/meta.ts";

/** Document types that print as sales sheets (ClassicPrintSheet) and pick up the forced HSN column when e-invoicing is on. */
export const EINVOICE_HSN_PRINT_KINDS = ["invoice", "proforma", "quotation", "credit-note", "debit-note"] as const;

function codeToken(hsn: string | undefined): string {
  return String(hsn || "").trim().replace(/[^A-Za-z0-9]/g, "");
}

/**
 * Drop the print-time "HSN/SAC {code}" tail that toSheet / withItemTaxCode appends to extraDesc
 * (optionally after " · ").
 */
export function stripHsnFromExtra(extra: string | undefined, hsn: string | undefined): string {
  let text = String(extra || "").trim();
  const code = codeToken(hsn);
  if (code) text = text.replace(new RegExp(`(?:\\s*·\\s*)?HSN/SAC ${code}$`), "").trim();
  return text;
}

/**
 * Strip only the exact matching suffix "(HSN/SAC {code})" from a saved description (and spaces around it).
 * The same text in the middle of the name, or a different code, is left as it is.
 */
export function stripHsnFromDescription(description: string | undefined, hsn: string | undefined): string {
  const code = codeToken(hsn);
  if (!code) return String(description || "");
  return String(description || "").replace(new RegExp(`\\s*\\(HSN/SAC ${code}\\)\\s*$`), "");
}

/** A display-only copy of a print line with the duplicate HSN text removed from description and extraDesc. */
export function stripDuplicateHsnFromPrintLine<T extends Pick<PrintLine, "description" | "extraDesc" | "hsnCode">>(it: T): T {
  const code = String(it.hsnCode || "").trim();
  if (!code) return it;
  const description = stripHsnFromDescription(it.description, it.hsnCode);
  const extraDesc = stripHsnFromExtra(it.extraDesc, it.hsnCode);
  if (description === (it.description || "") && extraDesc === String(it.extraDesc || "").trim()) {
    return extraDesc === it.extraDesc ? it : { ...it, extraDesc };
  }
  return { ...it, description, extraDesc };
}

/**
 * Fix 482 / Fix 262: the same rule as useEInvoiceOn — UAE tax rules and the company's "Use e-invoicing" switch
 * (settings.einvoice_enabled). The window copy of settings already folds in the licence module (helpers.ts).
 */
export function printForcesHsnColumn(
  kind: string,
  settings: { tax_regime?: string | null; einvoice_enabled?: boolean | null },
): boolean {
  if (!(EINVOICE_HSN_PRINT_KINDS as readonly string[]).includes(kind)) return false;
  return normalizeRegime(settings.tax_regime) === "AE" && settings.einvoice_enabled === true;
}

/**
 * Classic (non-GST) PrintSheet: the HSN / HS-code column is shown when the Fix 440 extra column is on and set to the
 * item's HS code, or when UAE e-invoicing forces it on a sales document. Receipts, payments and delivery notes never
 * have this column.
 */
export function classicShowsHsnColumn(
  kind: string,
  opts: Pick<InvoicePrintOpts, "extraColOn" | "extraColSource">,
  mode?: { voucher?: boolean; deliveryNote?: boolean },
  settings?: { tax_regime?: string | null; einvoice_enabled?: boolean | null },
): boolean {
  if (mode?.voucher || mode?.deliveryNote) return false;
  if (kind === "receipt" || kind === "payment" || kind === "delivery-note") return false;
  if (settings && printForcesHsnColumn(kind, settings) && opts.extraColOn !== false) return true;
  return opts.extraColOn === true && opts.extraColSource === "hs";
}

/** Print options with the HS-code column forced on when UAE e-invoicing is enabled for a sales document. */
export function printOptsWithForcedHsn(
  kind: string,
  settings: { tax_regime?: string | null; einvoice_enabled?: boolean | null },
  opts: InvoicePrintOpts,
): InvoicePrintOpts {
  if (!printForcesHsnColumn(kind, settings)) return opts;
  // Fix 664: a column the company switched off in Invoice Design (explicit false) stays off
  if (opts.extraColOn === false) return opts;
  return { ...opts, extraColOn: true, extraColSource: "hs" };
}

export function sheetPrintOpts(
  kind: string,
  settings: { tax_regime?: string | null; einvoice_enabled?: boolean | null; invoice_print_opts?: string | null },
): InvoicePrintOpts {
  return printOptsWithForcedHsn(kind, settings, parsePrintOpts(settings.invoice_print_opts));
}

export function printLinesWithoutDuplicateHsn<T extends Pick<PrintLine, "description" | "extraDesc" | "hsnCode">>(
  items: T[] | undefined,
  columnShown: boolean,
  settings?: { tax_regime?: string | null },
): T[] {
  const list = items || [];
  if (columnShown) return list.map((it) => stripDuplicateHsnFromPrintLine(it));
  if (!settings || normalizeRegime(settings.tax_regime) === "IN") return list;
  // the text the print adds by itself goes; a name that was typed with a code stays as it was typed
  return list.map((it) => {
    const extraDesc = stripHsnFromExtra(it.extraDesc, it.hsnCode);
    return extraDesc === String(it.extraDesc || "").trim() ? it : { ...it, extraDesc };
  });
}
