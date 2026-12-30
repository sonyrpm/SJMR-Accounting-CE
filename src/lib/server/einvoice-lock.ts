import type { Sql } from "@/lib/db";
import { moduleInLicence } from "@/lib/module-flags";
import { einvoiceTable, einvoiceWord, isMarkedSent, sentLockMessage, type EInvoiceKind } from "@/lib/einvoice-lock";
import { usesComponentTax } from "@/lib/gst-context";
import { typedLinesMessage, type LineLike } from "@/lib/einvoice-lines";

/**
 * Fix 265. Called inside the edit and delete of a tax invoice and a credit note: a document that was marked as sent to the
 * e-invoicing provider is refused, but only while Settings > E-invoicing is on (Owner: the lock works only with
 * e-invoicing enabled; with the switch off nothing is locked, and the marks come back into force when it is turned on again).
 * A book without the columns yet (older books) reads as "not sent".
 */
const AZDAN_PENDING = ["SJMR_SENDING", "SJMR_NOT_FOUND", "SUBMITTED", "QUEUED", "PROCESSING", "SENDING", "QUARANTINED"];
export async function assertEInvoiceNotSent(sql: Sql, kind: EInvoiceKind, id: string): Promise<void> {
  if (!id) return;
  // Fix 362: an India document that got its IRN from the e-invoice portal is locked whatever the UAE switch says (the UAE switch is for UAE books)
  if (usesComponentTax()) {
    // same rule as the UAE: with the e-invoicing switch off nothing is locked (the marks come back into force when it is turned on again)
    const on = (await sql.query<{ gst_einvoice_applicable: boolean | null }>("select gst_einvoice_applicable from settings where id = 'company'").catch(() => []))[0]?.gst_einvoice_applicable === true && moduleInLicence("einvoiceIN"); // Fix 366: also needs the licence module
    if (!on) return;
    const t = einvoiceTable(kind);
    const nc = kind === "invoice" ? "invoice_no" : "credit_note_no";
    const r = (await sql.query<{ einvoice_sent_at: unknown; no: string | null }>(`select einvoice_sent_at, ${nc} as no from ${t} where id = $1`, [id]).catch(() => []))[0];
    if (r && isMarkedSent(r.einvoice_sent_at)) throw new Error(`This ${einvoiceWord(kind)}${r.no ? ` ${r.no}` : ""} has an IRN from the e-invoice portal, so it cannot be edited or deleted. ${kind === "invoice" ? "Make a credit note to correct it." : ""}`.trim());
    return;
  }
  if (!(await einvoiceSwitchOn(sql))) return;
  const table = einvoiceTable(kind);
  const noColumn = kind === "invoice" ? "invoice_no" : "credit_note_no";
  type LockRow = { einvoice_sent_at: unknown; einvoice_status?: string | null; einvoice_request_key?: string | null; no: string | null };
  // Fix 486: a book without the 0124 columns still reads the sent mark (the older query), so the Fix 265 lock never falls away
  const rows = await sql
    .query<LockRow>(`select einvoice_sent_at, einvoice_status, einvoice_request_key, ${noColumn} as no from ${table} where id = $1`, [id])
    .catch(() => sql.query<LockRow>(`select einvoice_sent_at, ${noColumn} as no from ${table} where id = $1`, [id]))
    .catch(() => [] as LockRow[]);
  const row = rows[0];
  if (row && isMarkedSent(row.einvoice_sent_at)) throw new Error(sentLockMessage(kind, String(row.no || ""), row.einvoice_sent_at));
  // Fix 486: an AZDAN submission that is (or may be) at the provider locks the document while e-invoicing is on (Owner 2026-11-26:
  // the switch-off bypass stays, like the Fix 265 lock). A refused send (SJMR_FAILED, nothing recorded) stays editable so it can be corrected.
  if (row?.einvoice_request_key && AZDAN_PENDING.includes(row.einvoice_status || "")) {
    throw new Error(`This ${einvoiceWord(kind)} has an AZDAN submission in progress or already at the provider. Check submission status before editing or deleting it.`);
  }
}

/**
 * Fix 270: while e-invoicing is on, a tax invoice may only have lines that are items from the list (no hand-typed line). With the switch
 * off nothing is checked. Called inside the save of an invoice and in the conversion of a proforma.
 */
export async function assertItemLines(sql: Sql, lines: LineLike[]): Promise<void> {
  if (await einvoiceSwitchOn(sql)) {
    const problem = typedLinesMessage(lines);
    if (problem) throw new Error(problem);
    return;
  }
  // Fix 467: with e-invoicing off the company setting decides (default on = typed lines allowed)
  const row = (await sql.query<{ allow_typed_lines: boolean | null }>("select allow_typed_lines from settings where id = 'company'").catch(() => []))[0];
  if (row?.allow_typed_lines === false) {
    const problem = typedLinesMessage(lines, "setting");
    if (problem) throw new Error(problem);
  }
}

/** True while the company's e-invoicing switch is on. */
export async function einvoiceSwitchOn(sql: Sql): Promise<boolean> {
  const row = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0];
  return row?.einvoice_enabled === true && moduleInLicence("einvoiceAE"); // Fix 277: also needs the licence module
}

export type SentState = { sentAt: string; sentBy: string; uuid: string };

/** The sent state of one document, or null when it is not marked sent. */
export async function readSentState(sql: Sql, kind: EInvoiceKind, id: string): Promise<SentState | null> {
  const table = einvoiceTable(kind);
  const rows = await sql
    .query<{ einvoice_sent_at: unknown; einvoice_sent_by: string | null; einvoice_uuid: string | null }>(
      `select einvoice_sent_at, einvoice_sent_by, einvoice_uuid from ${table} where id = $1`, [id])
    .catch(() => []);
  const r = rows[0];
  if (!r || !isMarkedSent(r.einvoice_sent_at)) return null;
  const at = r.einvoice_sent_at instanceof Date ? r.einvoice_sent_at.toISOString() : String(r.einvoice_sent_at);
  return { sentAt: at, sentBy: String(r.einvoice_sent_by || ""), uuid: String(r.einvoice_uuid || "") };
}

/**
 * Fix 904: the sent mark of this document comes only from a Sandbox test (locked automatically after the test network approved it). Read
 * from the audit trail: the last mark is the automatic one of a Sandbox. A mark made by hand, or by a Live send, is never one.
 */
export async function sandboxMarkOnly(sql: Sql, kind: EInvoiceKind, id: string): Promise<boolean> {
  const rows = await sql
    .query<{ action: string; notes: string | null }>(
      `select action, notes from audit_logs where entity_id = $1 and entity_type = $2 and action in ('EINVOICE_AUTO_LOCKED', 'EINVOICE_MARKED_SENT')
        order by created_at desc limit 1`,
      [id, kind === "invoice" ? "Invoice" : "CreditNote"],
    )
    .catch(() => []);
  return rows[0]?.action === "EINVOICE_AUTO_LOCKED" && /\(Sandbox\) reports/.test(String(rows[0].notes || ""));
}

/** Marks one saved document as sent. Returns false when it is not there or already marked (nothing changes). */
export async function markSentRow(sql: Sql, kind: EInvoiceKind, id: string, by: string, uuid: string): Promise<boolean> {
  const table = einvoiceTable(kind);
  const rows = await sql.query<{ id: string }>(
    `update ${table} set einvoice_sent_at = now(), einvoice_sent_by = $2, einvoice_uuid = $3
     where id = $1 and einvoice_sent_at is null returning id`,
    [id, by, uuid],
  );
  return rows.length > 0;
}

/** Clears the sent mark. Returns the state that was cleared, or null when the document was not marked. */
export async function clearSentRow(sql: Sql, kind: EInvoiceKind, id: string): Promise<SentState | null> {
  const before = await readSentState(sql, kind, id);
  if (!before) return null;
  const table = einvoiceTable(kind);
  await sql.query(`update ${table} set einvoice_sent_at = null, einvoice_sent_by = null, einvoice_uuid = null where id = $1`, [id]);
  return before;
}

export { einvoiceWord };
