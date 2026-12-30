import type { Sql } from "@/lib/db";
import { einvoiceTable, type EInvoiceKind } from "@/lib/einvoice-lock";
import { LOCAL_FAILED, LOCAL_SENDING, SENDING_STALE_MINUTES, type ProviderDocState, type ProviderEnv } from "@/lib/einvoice-provider";

/**
 * Fix 271: the provider state columns of an invoice or credit note (migration 0099). The provider's API key is never here.
 * A book that does not have the columns yet reads as "never sent".
 */
type Row = {
  einvoice_provider: string | null;
  einvoice_env: string | null;
  einvoice_entry_id: string | null;
  einvoice_status: string | null;
  einvoice_tax_status: string | null;
  einvoice_status_at: unknown;
  einvoice_message: string | null;
};
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : "");

export async function readProviderState(sql: Sql, kind: EInvoiceKind, id: string): Promise<ProviderDocState | null> {
  const rows = await sql
    .query<Row>(
      `select einvoice_provider, einvoice_env, einvoice_entry_id, einvoice_status, einvoice_tax_status, einvoice_status_at, einvoice_message
         from ${einvoiceTable(kind)} where id = $1`,
      [id],
    )
    .catch(() => [] as Row[]);
  const r = rows[0];
  if (!r || !r.einvoice_status) return null;
  return {
    provider: String(r.einvoice_provider || ""),
    env: r.einvoice_env === "LIVE" ? "LIVE" : r.einvoice_env === "SANDBOX" ? "SANDBOX" : "",
    entryId: String(r.einvoice_entry_id || ""),
    status: String(r.einvoice_status || ""),
    taxStatus: String(r.einvoice_tax_status || ""),
    message: String(r.einvoice_message || ""),
    at: iso(r.einvoice_status_at),
  };
}

/** Server-only: exact first attempt. Never return the XML or retry key to the UI. */
export type Submission = { number: string; xml: string; key: string; uuid: string; provider: string; env: ProviderEnv | "" };
export async function readSubmission(sql: Sql, kind: EInvoiceKind, id: string): Promise<Submission | null> {
  const rows = await sql.query<{ einvoice_request_no: string | null; einvoice_request_xml: string | null; einvoice_request_key: string | null; einvoice_request_uuid: string | null; einvoice_provider: string | null; einvoice_env: string | null }>(
    `select einvoice_request_no, einvoice_request_xml, einvoice_request_key, einvoice_request_uuid, einvoice_provider, einvoice_env from ${einvoiceTable(kind)} where id = $1`, [id],
  );
  const r = rows[0];
  return r?.einvoice_request_xml ? { number: String(r.einvoice_request_no || ""), xml: r.einvoice_request_xml, key: String(r.einvoice_request_key || ""), uuid: String(r.einvoice_request_uuid || ""), provider: String(r.einvoice_provider || ""), env: r.einvoice_env === "LIVE" ? "LIVE" : r.einvoice_env === "SANDBOX" ? "SANDBOX" : "" } : null;
}

/**
 * Atomically stores the exact outbound request and marks the document sending. An AZDAN retry
 * can claim only the same key after a confirmed 404; other provider behaviour remains unchanged.
 */
export async function claimSend(sql: Sql, kind: EInvoiceKind, id: string, provider: string, env: ProviderEnv, request?: { number: string; xml: string; key: string; uuid: string }): Promise<boolean> {
  if (!request) {
    // Fix 486: callers without a saved request (India IRP, Fix 362) keep the Fix 271 claim exactly as it was
    const legacy = await sql.query<{ id: string }>(
      `update ${einvoiceTable(kind)}
          set einvoice_provider = $2, einvoice_env = $3, einvoice_status = $4, einvoice_status_at = now(), einvoice_message = null
        where id = $1
          and (coalesce(einvoice_status, '') <> $4 or einvoice_status_at < now() - ($5 || ' minutes')::interval)
        returning id`,
      [id, provider, env, LOCAL_SENDING, String(SENDING_STALE_MINUTES)],
    );
    return legacy.length > 0;
  }
  const rows = await sql.query<{ id: string }>(
    `update ${einvoiceTable(kind)}
        set einvoice_provider = $2, einvoice_env = $3, einvoice_status = $4, einvoice_status_at = now(), einvoice_message = null,
            einvoice_request_no = $6, einvoice_request_xml = $7, einvoice_request_key = $8, einvoice_request_uuid = $9,
            einvoice_entry_id = case when $2 in ('azdan', 'azdan_dev') or einvoice_env is distinct from $3 then null else einvoice_entry_id end,
            einvoice_tax_status = case when $2 in ('azdan', 'azdan_dev') or einvoice_env is distinct from $3 then null else einvoice_tax_status end
      where id = $1
        and ${kind === "invoice" ? "invoice_no" : "credit_note_no"} = $6
        and (coalesce(einvoice_status, '') = ''
          or (coalesce(einvoice_status, '') = 'SJMR_NOT_FOUND' and einvoice_provider = $2 and einvoice_env = $3 and einvoice_request_key = $8)
          or ($2 in ('azdan', 'azdan_dev') and einvoice_status in ('SJMR_FAILED', 'FAILED', 'REJECTED', 'VALIDATION_FAILED', 'ERROR', 'TRANSMISSION_FAILED', 'DRAFT'))
          or ($3 = 'LIVE' and einvoice_env = 'SANDBOX' and einvoice_entry_id is not null and einvoice_status not in ('SJMR_SENDING', 'SJMR_FAILED', 'SJMR_NOT_FOUND'))
          or ($2 = 'wafeq' and einvoice_provider = $2 and einvoice_status = 'SJMR_FAILED')
          or ($2 not in ('azdan', 'azdan_dev', 'wafeq') and (coalesce(einvoice_status, '') <> $4 or einvoice_status_at < now() - ($5 || ' minutes')::interval)))
      returning id`,
    [id, provider, env, LOCAL_SENDING, String(SENDING_STALE_MINUTES), request.number, request.xml, request.key, request.uuid],
  );
  return rows.length > 0;
}

/** A definitive refusal can be recorded; uncertain network outcomes must remain recoverable. */
export async function failSend(sql: Sql, kind: EInvoiceKind, id: string, message: string): Promise<void> {
  await sql.query(
    `update ${einvoiceTable(kind)} set einvoice_status = $2, einvoice_status_at = now(), einvoice_message = $3 where id = $1 and einvoice_status = $4`,
    [id, LOCAL_FAILED, message.slice(0, 500), LOCAL_SENDING],
  );
}

/** AZDAN returned 404 for the saved key. A later retry must reuse exactly this request. A refused send (SJMR_FAILED) stays correctable. */
export async function markSubmissionNotFound(sql: Sql, kind: EInvoiceKind, id: string, key: string): Promise<void> {
  await sql.query(
    `update ${einvoiceTable(kind)} set einvoice_status = 'SJMR_NOT_FOUND', einvoice_status_at = now(),
      einvoice_message = 'AZDAN has no transaction for the saved retry key. Send again reuses the same file and key.'
      where id = $1 and einvoice_request_key = $2 and einvoice_status in ('SJMR_SENDING', 'SJMR_NOT_FOUND')`,
    [id, key],
  );
}

/** Stores what the provider answered (after a send or a refresh). */
export async function saveProviderState(
  sql: Sql,
  kind: EInvoiceKind,
  id: string,
  s: { provider: string; env: ProviderEnv; entryId: string; status: string; taxStatus?: string; message?: string; uuid?: string },
): Promise<void> {
  await sql.query(
    `update ${einvoiceTable(kind)}
        set einvoice_provider = $2, einvoice_env = $3, einvoice_entry_id = $4, einvoice_status = $5, einvoice_tax_status = $6,
            einvoice_status_at = now(), einvoice_message = $7,
            einvoice_uuid = case when $8 <> '' then $8 else einvoice_uuid end
      where id = $1`,
    [id, s.provider, s.env, s.entryId || null, s.status, s.taxStatus || null, (s.message || "").slice(0, 500) || null, s.uuid || ""],
  );
}

/**
 * Fix 629: keeps the exact e-invoice given to the provider (or marked as sent) on the document, for the record the law asks for
 * (MD 243 of 2025 Art. 11; MoF guidelines V2.1 section 5.4: kept 5 years and produced on request). A later send replaces it.
 */
export async function archiveEInvoice(sql: Sql, kind: EInvoiceKind, id: string, content: string): Promise<void> {
  if (!content) return;
  await sql.query(
    `update ${einvoiceTable(kind)} set einvoice_archive_xml = $2, einvoice_archived_at = now() where id = $1`,
    [id, content],
  );
}
