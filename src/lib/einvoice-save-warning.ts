/**
 * Fix 470b: the Save warning of an invoice or credit note that cannot currently generate a compliant e-invoice. The server
 * refuses the save with this marker, a one-time confirmation token and the fingerprint of the figures it would save; the window
 * shows the message with two buttons and, when the user picks "Save without a valid e-invoice", sends the same save again with
 * the token and the fingerprint (einvoiceVatConfirm). Pure: shared by the server and the window.
 */
export const EINVOICE_VAT_PREFIX = "EINVOICE_VAT: ";

export const EINVOICE_VAT_TITLE = "E-invoice VAT check";
export const EINVOICE_VAT_BACK = "Go back and review VAT rounding";
export const EINVOICE_VAT_SAVE = "Save without a valid e-invoice";
export const EINVOICE_VAT_NOT_SAVED = "Not saved. Review the VAT rounding of this document.";

export type EinvoiceVatAsk = { token: string; fingerprint: string; message: string };
export type EinvoiceVatConfirm = { token: string; fingerprint: string };

export function einvoiceVatRefusal(ask: EinvoiceVatAsk): string {
  return `${EINVOICE_VAT_PREFIX}${ask.token}|${ask.fingerprint}|${ask.message}`;
}

/** The ask inside a refused save, or null when the error is something else. */
export function einvoiceVatAsk(err: unknown): EinvoiceVatAsk | null {
  const text = err instanceof Error ? err.message : String(err ?? "");
  const at = text.indexOf(EINVOICE_VAT_PREFIX);
  if (at < 0) return null;
  const rest = text.slice(at + EINVOICE_VAT_PREFIX.length);
  const a = rest.indexOf("|");
  const b = a < 0 ? -1 : rest.indexOf("|", a + 1);
  if (a <= 0 || b <= a + 1) return null;
  return { token: rest.slice(0, a), fingerprint: rest.slice(a + 1, b), message: rest.slice(b + 1) };
}

/** The confirmation a save carries, or null when it carries none (or a malformed one). */
export function einvoiceVatConfirmOf(data: unknown): EinvoiceVatConfirm | null {
  const raw = data && typeof data === "object" ? (data as { einvoiceVatConfirm?: unknown }).einvoiceVatConfirm : null;
  if (!raw || typeof raw !== "object") return null;
  const token = String((raw as { token?: unknown }).token ?? "");
  const fingerprint = String((raw as { fingerprint?: unknown }).fingerprint ?? "");
  return token && fingerprint ? { token, fingerprint } : null;
}
