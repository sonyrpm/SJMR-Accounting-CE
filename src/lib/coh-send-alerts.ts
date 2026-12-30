/** Fix 814: plain rules behind the COH Excel send messages (Send list on the COH Excel screen and the phone petty cash cards). No screen code here. */

/** The main PC says the workbook is open (or locked): every later send would fail the same way. */
export function workbookOpen(message: string): boolean {
  return /currently open|is open|locked/i.test(String(message || ""));
}

/** The person may be on a phone or another PC, where they cannot close Excel: say where the workbook is open and what to do next. */
export function cohSendError(message: string): string {
  const text = String(message || "").trim() || "Could not send to COH Excel.";
  return workbookOpen(text)
    ? "The COH Excel workbook is open on the main PC. Close Excel on the main PC (ask someone there if you are on a phone), then tap Retry failed."
    : text;
}

/** The button text while a group is sent: "Sending 3 of 10…" (done = vouchers finished so far). */
export function sendingLabel(done: number, of: number): string {
  return of > 1 ? `Sending ${Math.min(done + 1, of)} of ${of}…` : "Sending…";
}

/** The Send list tab, with the number of vouchers not sent yet. */
export function sendTabLabel(unsent: number | null | undefined): string {
  return unsent && unsent > 0 ? `Send list · ${unsent}` : "Send list";
}

export type CohSendSummary = {
  sent: number;
  failed: Array<{ id: string; voucherNo: string; reason: string }>;
  notTried: number;
  text: string;
  tone: "success" | "warn" | "danger";
};

/** What a group send came to. result: id -> "Sent" or the reason it failed; a voucher with no result was not tried (sending stopped first). */
export function cohSendSummary(list: Array<{ id: string; voucherNo: string }>, result: Record<string, string>): CohSendSummary {
  const sent = list.filter((r) => result[r.id] === "Sent").length;
  const failed = list.filter((r) => result[r.id] && result[r.id] !== "Sent").map((r) => ({ id: r.id, voucherNo: r.voucherNo, reason: cohSendError(result[r.id]) }));
  const notTried = list.length - sent - failed.length;
  const parts = [`${sent} sent`];
  if (failed.length) parts.push(`${failed.length} failed`);
  if (notTried) parts.push(`${notTried} not tried`);
  return { sent, failed, notTried, text: parts.join(" · "), tone: !failed.length && !notTried ? "success" : sent ? "warn" : "danger" };
}

/** Vouchers outside the chosen dates that are still not sent: "5 receipts dated before 19/11/2026 are not sent to COH Excel." */
export function olderUnsentText(older: number, kind: "receipt" | "payment", from: string, formatDate: (d: string) => string = (d) => d): string {
  if (!(older > 0) || !from) return "";
  const word = kind === "payment" ? (older === 1 ? "vendor payment" : "vendor payments") : (older === 1 ? "receipt" : "receipts");
  return `${older} ${word} dated before ${formatDate(from)} ${older === 1 ? "is" : "are"} not sent to COH Excel.`;
}
