// Plan v3 section 7 (Phase 2b): idempotent saves. One row per save request, written in the same transaction as the save.
// Shared by the main PC (server-fns-host.mjs), the schema (feature-schema.mjs) and the window client (server-fn-client.ts).

/**
 * Fix 385: background polls and "plan" answers that create nothing a retry could duplicate keep no request row. The dashboard alert poll
 * wrote one row about every 20 seconds (4,000+ rows in two days, a third of a company backup).
 */
export const NO_REQUEST_ROW = new Set(["dashboard-tasks.pollDashboardAlerts", "whatsapp.whatsappDeliveryPlan"]);

/** A client-made id: UUID or similar, 16-100 letters, digits and dashes. */
export const SAVE_REQUEST_ID = /^[A-Za-z0-9-]{16,100}$/;

export const SAVE_REQUEST_STATEMENTS = [
  `create table if not exists save_requests (
      request_id text primary key,
      session_id text not null default '',
      user_id text not null,
      kind text not null,
      doc_id text not null default '',
      state text not null default 'pending',
      atomic boolean not null default true,
      created_at timestamptz not null default now(),
      result jsonb
    )`,
  "create index if not exists save_requests_created_idx on save_requests (created_at)",
];

/** @type {Record<string, [string, number]>} */
const MESSAGES = {
  "request-id-invalid": ["The save reference is not valid. Reload the page and save again.", 400],
  "request-id-reused": ["This save reference belongs to another save. Reload the page and save again.", 409],
  "save-already-done": ["This save was already completed. Refresh to see it; it was not saved twice.", 409],
  "save-partial": ["An earlier attempt of this save stopped part way. Check the document before saving again.", 409],
};

/** @param {string} code */
export function saveRequestError(code) {
  const [message, status] = MESSAGES[code];
  return Object.assign(new Error(message), { code, status });
}

/** The saved document's id, when the action's result names one. */
/** @param {any} value */
export function docIdOf(value) {
  if (!value || typeof value !== "object") return "";
  const id = value.id ?? value.docId ?? value.voucherId ?? value.invoiceId;
  return typeof id === "string" || typeof id === "number" ? String(id).slice(0, 200) : "";
}
