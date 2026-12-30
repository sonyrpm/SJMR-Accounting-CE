/** Fix 766 / 768: the "Simple receipt" tick (print preview). A receipt with a settlement discount can print one amount (Total settlement) and no discount line. */

/** The tick only means something while there is a discount. */
export function simpleReceiptApplies(discount: number): boolean {
  return Number.isFinite(discount) && discount > 0;
}

/**
 * The value saved with a receipt. A save that does not send the tick (an older screen, a link or allocation save) keeps the
 * receipt's earlier choice; a receipt without a discount is never simple.
 */
export function savedSimpleReceipt(requested: unknown, previous: boolean, discount: number): boolean {
  const wanted = requested === undefined ? previous : requested === true;
  return wanted && simpleReceiptApplies(discount);
}

/** Fix 769: receipt copies at print time (preview Copies box and the company's default). */
export const RECEIPT_MAX_COPIES = 4;

/** A whole number from 1 to 4; anything else (empty, text, 0, 9) starts at 1 or is held at the limits. */
export function clampReceiptCopies(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(RECEIPT_MAX_COPIES, n);
}

/**
 * The sheets of one print job: copy 1 is the receipt as saved (simple when ticked), every further copy is the normal receipt
 * with its discount lines. With the tick off every copy is normal.
 */
export function receiptCopySheets(copies: number, simple: boolean): { simple: boolean }[] {
  const count = clampReceiptCopies(copies);
  return Array.from({ length: count }, (_, i) => ({ simple: i === 0 && simple }));
}
