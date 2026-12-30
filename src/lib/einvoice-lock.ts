/**
 * Fix 265: the lock of a tax invoice or credit note that was marked "sent to the e-invoicing provider". Under the UAE rules a
 * document that has been sent cannot be changed or cancelled; a credit note corrects it. Pure text and rules, no database.
 */

export type EInvoiceKind = "invoice" | "credit-note";

/** The table that holds the document of this kind. */
export function einvoiceTable(kind: EInvoiceKind): "invoices" | "credit_notes" {
  if (kind === "invoice") return "invoices";
  if (kind === "credit-note") return "credit_notes";
  throw new Error("Unknown document kind");
}

/** "invoice" or "credit note" for messages. */
export function einvoiceWord(kind: EInvoiceKind): string {
  return kind === "invoice" ? "invoice" : "credit note";
}

/** Day of a stored time stamp, for messages. */
function dayOf(sentAt: unknown): string {
  const raw = sentAt instanceof Date ? sentAt.toISOString() : String(sentAt ?? "");
  return raw.slice(0, 10);
}

/** The plain refusal shown when someone tries to change or delete a sent document. */
export function sentLockMessage(kind: EInvoiceKind, no: string, sentAt: unknown): string {
  const word = einvoiceWord(kind);
  const fix = kind === "invoice" ? "Make a credit note to correct it." : "It cannot be changed.";
  return `This ${word}${no ? ` ${no}` : ""} was marked as sent to the e-invoicing provider${dayOf(sentAt) ? ` on ${dayOf(sentAt)}` : ""}, so it cannot be edited or deleted. ${fix} If it was marked as sent by mistake, unlock it with the Hi-Sec PIN.`;
}

/** True when the stored time stamp says the document was marked as sent. */
export function isMarkedSent(sentAt: unknown): boolean {
  return sentAt !== null && sentAt !== undefined && String(sentAt).trim() !== "";
}

/** A reason of at least five characters is needed to unlock; returns the trimmed text or throws the plain message. */
export function unlockReason(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (text.length < 5) throw new Error("Write the reason for unlocking (at least 5 characters).");
  return text.slice(0, 300);
}
