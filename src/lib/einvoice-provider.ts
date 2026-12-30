/**
 * Fix 271. The last known state of a tax invoice or credit note at the e-invoicing provider, in plain words, and the rules for
 * sending it (again). Pure: no database, no screen, no network.
 */
export type ProviderEnv = "SANDBOX" | "LIVE";

export type ProviderDocState = {
  provider: string;
  env: ProviderEnv | "";
  entryId: string;
  status: string;
  taxStatus: string;
  message: string;
  at: string;
};

/** Our own two marks (not the provider's): a send is under way, and a send that failed before the provider answered. */
export const LOCAL_SENDING = "SJMR_SENDING";
export const LOCAL_FAILED = "SJMR_FAILED";
/** A send that has been "under way" longer than this (minutes) is taken as lost and may be started again. */
export const SENDING_STALE_MINUTES = 10;

const WORDS: Record<string, string> = {
  [LOCAL_SENDING]: "Sending to the provider...",
  [LOCAL_FAILED]: "The last send did not reach the provider",
  SJMR_NOT_FOUND: "AZDAN has no transaction for the saved request: Send again reuses the same file and key",
  DRAFT: "Saved at the provider as a draft (not sent)",
  FORWARDED: "Delivered to the buyer’s provider",
  DELIVERED_CONFIRMED: "Delivered to the buyer",
  REPORTING_ONLY: "Accepted for reporting only",
  NOT_APPLICABLE: "Reporting only",
  QUEUED: "Queued for delivery",
  SUBMITTED: "Sent to the provider, waiting for it to start",
  PROCESSING: "The provider is processing it",
  VALIDATION_PASSED: "Passed the provider's checks",
  VALIDATION_FAILED: "The provider's checks refused it",
  SENDING: "The provider is delivering it",
  DELIVERED: "Delivered to the buyer's provider",
  ACKNOWLEDGED: "Delivered and acknowledged",
  REJECTED: "Rejected",
  ERROR: "The provider reported an error",
  TRANSMISSION_FAILED: "Delivery failed, the provider will retry",
  CREDIT_NOTE_ISSUED: "A credit note was issued against it",
  FAILED: "Delivery failed",
  QUARANTINED: "Held by the provider for review",
  RECEIVED: "Received",
  // Fix 468: AZDAN, the buyer has no Peppol address: the invoice is reported to the FTA only (a finished send)
  REPORTED_TO_FTA: "Reported to the tax authority (the buyer has no Peppol address)",
};
const TAX_WORDS: Record<string, string> = {
  REPORTING: "Tax authority: awaiting confirmation",
  REPORTED: "Tax authority: report accepted",
  NOT_INITIATED: "Tax authority: not reported yet",
  REPORTING_INITIATED: "Tax authority: report sent",
  REPORTING_CONFIRMED: "Tax authority: report received",
  TDD_VALIDATION_PASSED: "Tax authority: checks passed",
  TDD_VALIDATION_FAILED: "Tax authority: checks failed",
  TDD_TRANSMISSION_FAILED: "Tax authority: delivery failed",
  ACKNOWLEDGED: "Tax authority: acknowledged",
  REJECTED: "Tax authority: rejected",
  WITHDRAW_INITIATED: "Tax authority: withdrawal started",
  WITHDRAWN: "Tax authority: withdrawn",
  // Fix 468: AZDAN's Tax Data Document status
  SENT: "Tax authority: report sent",
  NOT_MADE: "Tax authority: report not made yet",
};

export const statusWords = (status: string): string => WORDS[status] || (status ? `Status: ${status}` : "Not sent to the provider");
export const taxStatusWords = (status: string): string => (status ? TAX_WORDS[status] || `Tax authority: ${status}` : "");

/** Statuses after which a Live send may be tried again (the document never went through). */
const RESEND_OK = new Set(["", LOCAL_FAILED, "DRAFT", "VALIDATION_FAILED", "REJECTED", "ERROR", "TRANSMISSION_FAILED", "FAILED"]);

/** True when the provider's entry in this status may still be overwritten (the document never went through). */
export const isResendable = (status: string): boolean => RESEND_OK.has(status);

/** True once the provider has delivered the document: nothing more to wait for. */
export const isFinalStatus = (status: string): boolean => status === "DELIVERED" || status === "ACKNOWLEDGED" || status === "REPORTED_TO_FTA";

/** A Wafeq submission can finish on the reporting-only route, with no buyer delivery. */
export function providerApproved(state: Pick<ProviderDocState, "provider" | "status" | "taxStatus">): boolean {
  if (state.provider !== "wafeq") return isFinalStatus(state.status);
  return state.taxStatus === "REPORTED" && ["FORWARDED", "DELIVERED_CONFIRMED", "NOT_APPLICABLE", "REPORTING_ONLY"].includes(state.status);
}

/** Tone for the screen: green delivered, red refused or failed, amber on the way. */
export function statusTone(status: string): "ok" | "bad" | "wait" | "none" {
  if (!status) return "none";
  if (status === "DRAFT") return "wait";
  if (isFinalStatus(status)) return "ok";
  if (RESEND_OK.has(status)) return "bad";
  return "wait";
}

function minutesSince(at: string, now: number): number {
  const t = Date.parse(at);
  return Number.isFinite(t) ? (now - t) / 60000 : Infinity;
}

/**
 * May this document be sent now? In Sandbox (testing) always, except while a send is under way. In Live only when it has not gone
 * through (never sent, failed, refused or rejected), so a delivered e-invoice is never sent twice.
 */
export function sendAllowed(state: ProviderDocState | null, env: ProviderEnv, now = Date.now()): { ok: true } | { ok: false; reason: string } {
  if (!state || !state.status) return { ok: true };
  if (state.status === LOCAL_SENDING && minutesSince(state.at, now) < SENDING_STALE_MINUTES) {
    return { ok: false, reason: "A send of this document is already under way. Wait a minute, then press Refresh status." };
  }
  if (state.status === "SJMR_NOT_FOUND") return { ok: true }; // Fix 486: the server reuses the saved XML and key
  if (env === "SANDBOX") return { ok: true };
  if (state.env === "SANDBOX") return { ok: true }; // a test send does not count for the Live send
  if (state.status === LOCAL_SENDING) return { ok: true }; // stale
  if (RESEND_OK.has(state.status)) return { ok: true };
  return { ok: false, reason: `This e-invoice was already sent (${statusWords(state.status).toLowerCase()}). It is not sent twice. To correct it, issue a credit note.` };
}

/** The question asked before anything leaves the PC. */
export function sendQuestion(label: string, env: ProviderEnv, what: "invoice" | "credit note", check: boolean, draftKept = true): string {
  const data = `this ${what} (customer name, TRN, amounts)`;
  if (check) return `This sends ${data} to ${label} to be checked. Nothing is delivered to the customer and the document is not locked.${draftKept ? " A draft stays at the provider." : " Nothing is stored at the provider."}`;
  if (env === "LIVE") return `This sends ${data} to ${label} in LIVE mode. It is delivered to your customer through the Peppol network and reported to the tax authority. After it is accepted this ${what} is locked.`;
  return `This sends ${data} to ${label} in SANDBOX (testing) mode. It goes to the test network only. When the provider approves it, the document is locked if 'Lock the document automatically' is on in Settings.`;
}

/** At most `max` reasons, one per line, for a message. */
export function reasonsText(reasons: string[], max = 6): string {
  const shown = reasons.slice(0, max).map((r) => `- ${r}`);
  if (reasons.length > max) shown.push(`- and ${reasons.length - max} more`);
  return shown.join("\n");
}

/**
 * Fix 284: one document must not reach Peppol through two providers. A Live e-invoice that another provider already took (and
 * that is not refused or failed) is not sent through this one. Sandbox sends are never blocked.
 */
export function otherProviderHolds(state: ProviderDocState | null, provider: string): boolean {
  if (!state || !state.status || !state.provider || state.provider === provider) return false;
  if (state.env !== "LIVE") return false;
  return !RESEND_OK.has(state.status) && state.status !== LOCAL_SENDING;
}

// ---------------------------------------------------------------- Fix 486: AZDAN submission recovery

/** AZDAN found nothing for the saved retry key: Send again reuses the exact saved file and key. */
export const LOCAL_NOT_FOUND = "SJMR_NOT_FOUND";
export const isWafeqProvider = (provider: string): boolean => provider === "wafeq" || provider === "wafeq_live";

export const isAzdanProvider = (provider: string): boolean => provider === "azdan" || provider === "azdan_dev";
/** AZDAN statuses after which a corrected file may be sent (new file, new key): refused before anything was recorded, or a FAILED transaction. */
export const AZDAN_FRESH_SEND = ["SJMR_FAILED", "FAILED", "REJECTED", "VALIDATION_FAILED", "ERROR", "TRANSMISSION_FAILED", "DRAFT"] as const;

/**
 * Fix 486: may an AZDAN document be sent now? Never sent; nothing found for the saved key (same file and key again); a send that was
 * refused or failed (a corrected file); or a Sandbox transaction moving to Live. Anything else - above all "sending" with no answer -
 * needs Check submission status first, so a retry can never create a second submission.
 */
export function azdanSendOpen(state: ProviderDocState | null, env: ProviderEnv): boolean {
  if (!state || !state.status) return true;
  if (state.status === LOCAL_NOT_FOUND) return true;
  if ((AZDAN_FRESH_SEND as readonly string[]).includes(state.status)) return true;
  return env === "LIVE" && state.env === "SANDBOX" && Boolean(state.entryId) && state.status !== LOCAL_SENDING;
}

/** Fix 486: the status check is offered for every saved state, also while "sending" (a timed-out or crashed send). */
export const refreshOffered = (state: ProviderDocState | null): boolean => Boolean(state && state.status);

/**
 * Fix 630: MoF guidelines V2.1 section 6.1: a business appoints ONE accredited service provider for both sending and receiving
 * e-invoices. The warning when the sales provider and the purchase (receiving) provider are different companies ("" = none).
 * The two AZDAN servers count as AZDAN, the two Wafeq connections as Wafeq.
 */
const providerCompany = (p: string): string => (p.startsWith("azdan") ? "azdan" : p.startsWith("wafeq") ? "wafeq" : p);
const PROVIDER_NAMES: Record<string, string> = { azdan: "AZDAN", wafeq: "Wafeq", aigentrix: "Aigentrix" };
export function oneProviderWarning(sendProvider: string, receiveProvider: string): string {
  const send = providerCompany(String(sendProvider || ""));
  const receive = providerCompany(String(receiveProvider || ""));
  if (!send || !receive || send === receive) return "";
  return `Sales e-invoices go through ${PROVIDER_NAMES[send] || send}, but supplier e-invoices are received through ${PROVIDER_NAMES[receive] || receive}. The Ministry of Finance rules (guidelines 6.1) say a business appoints only one accredited provider for both sending and receiving. Use the same provider for both.`;
}
