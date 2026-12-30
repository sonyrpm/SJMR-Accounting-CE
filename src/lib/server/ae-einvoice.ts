import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { moduleInLicence } from "@/lib/module-flags";
import { b2cNotice, einvoiceAppliesTo } from "@/lib/einvoice-b2c";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { requireModule, requireTick } from "@/lib/staff";
import { assertUaeBooks } from "@/lib/tax/uae-only";
import { localTodayISO } from "@/lib/utils";
import { buildReadiness, type ReadyResult } from "@/lib/einvoice-readiness";
import { loadReadinessInput, readinessWindow } from "@/lib/einvoice-readiness-sql";
import { loadPintAe } from "@/lib/tax/packs/ae/pint-ae-sql";
import { writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { einvoiceWord, unlockReason, type EInvoiceKind } from "@/lib/einvoice-lock";
import { clearSentRow, markSentRow, readSentState, sandboxMarkOnly, type SentState } from "@/lib/server/einvoice-lock";
import { archiveEInvoice, claimSend, failSend, markSubmissionNotFound, readProviderState, readSubmission, saveProviderState } from "@/lib/server/einvoice-provider-rows";
import { azdanSendOpen, isAzdanProvider, isWafeqProvider, providerApproved, LOCAL_SENDING, LOCAL_FAILED, LOCAL_NOT_FOUND, otherProviderHolds, sendAllowed, statusWords, type ProviderDocState, type ProviderEnv } from "@/lib/einvoice-provider";
import { einvoiceTable } from "@/lib/einvoice-lock";
import { hasPerm } from "@/lib/permissions";
import { CREDIT_REASONS, cleanCreditReason } from "@/lib/tax/packs/ae/einvoice-data";
import { creditReasonCode } from "@/lib/tax/packs/ae/pint-ae-sql";

/**
 * UAE e-invoicing. Fix 257: a read-only check of what in the books would stop an invoice or credit note from becoming an
 * e-invoice. Fix 262: the e-invoice file itself (PINT AE, UBL XML) of one saved invoice or credit note. Both posts nothing
 * and send nothing, and both are refused while Settings > E-invoicing > Use e-invoicing is off.
 */

export const EINVOICE_OFF = "E-invoicing is switched off for this company. Turn it on in Settings > E-invoicing.";
export const EINVOICE_NOT_LICENSED = "E-invoicing is not included in your licence. Ask for it to be added.";

/** Throws the plain message when the company switch is off (default). */
export async function requireEinvoiceOn(sql: Sql): Promise<void> {
  const row = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0];
  if (!moduleInLicence("einvoiceAE")) throw new Error(EINVOICE_NOT_LICENSED); // Fix 277: a licence module
  if (row?.einvoice_enabled !== true) throw new Error(EINVOICE_OFF);
}

export type EInvoiceReadiness = ReadyResult & { today: string; from: string; to: string; generatedAt: string };

export const einvoiceReadiness = createServerFn({ method: "GET", name: "ae-einvoice.einvoiceReadiness" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<EInvoiceReadiness> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const today = localTodayISO();
    const { from, to } = readinessWindow(today);
    const input = await loadReadinessInput(sql, from, to);
    return { ...buildReadiness(input), today, from, to, generatedAt: new Date().toISOString() };
  });

export type EInvoiceFile = { fileName: string; xml: string; uuid: string; problems: string[]; totals: { net: number; tax: number; payable: number } };

/** The e-invoice file of a saved invoice or credit note, or the plain reasons it cannot be built. */
export const einvoiceFile = createServerFn({ method: "GET", name: "ae-einvoice.einvoiceFile" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<EInvoiceFile> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, data.kind === "invoice" ? "invoices" : "creditNotes", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    if (data.kind !== "invoice" && data.kind !== "credit-note") throw new Error("Unknown document kind");
    const built = await loadPintAe(sql, data.kind, String(data.id || ""));
    return { fileName: built.fileName, xml: built.xml, uuid: built.uuid, problems: built.problems, totals: built.totals };
  });

/**
 * Fix 279: does e-invoicing apply to this saved document? Not for a consumer sale (the customer has no TRN, B2C): it stays an ordinary
 * invoice and the screen shows a plain note instead of the send buttons.
 */
export const einvoiceApplies = createServerFn({ method: "GET", name: "ae-einvoice.einvoiceApplies" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<{ applies: boolean; notice: string }> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const rows = await sql.query<{ name: string | null; trn: string | null; buyer_type: string | null }>(
      `select c.name, c.trn, to_jsonb(c)->>'buyer_type' as buyer_type from ${einvoiceTable(kind)} d join customers c on c.id = d.customer_id where d.id = $1`,
      [String(data.id || "")],
    );
    const row = rows[0];
    if (!row) return { applies: true, notice: "" };
    // Fix 629: a customer marked Business is e-invoiced with or without a TRN; one marked Consumer never is
    return einvoiceAppliesTo(row.trn, row.buyer_type) ? { applies: true, notice: "" } : { applies: false, notice: b2cNotice(row.name || "", kind, row.buyer_type) };
  });

function kindOf(raw: unknown): EInvoiceKind {
  if (raw !== "invoice" && raw !== "credit-note") throw new Error("Unknown document kind");
  return raw;
}

/** Fix 265: is this saved document marked as sent to the e-invoicing provider? Null while it is not (or e-invoicing is off). */
export const einvoiceSentState = createServerFn({ method: "GET", name: "ae-einvoice.einvoiceSentState" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<SentState | null> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "view");
    const on = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0]?.einvoice_enabled === true && moduleInLicence("einvoiceAE");
    if (!on) return null;
    return readSentState(sql, kind, String(data.id || ""));
  });

/**
 * Fix 265: the user says "I sent this file to my e-invoicing provider". From then on the invoice or credit note cannot be edited or
 * deleted. Only a document whose e-invoice file can be built is accepted, so a document that could never be an e-invoice is not locked.
 */
export const markEInvoiceSent = createServerFn({ method: "POST", name: "ae-einvoice.markEInvoiceSent" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<SentState> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    requireTick(staff, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const id = String(data.id || "");
    const built = await loadPintAe(sql, kind, id);
    if (built.problems.length || !built.xml) throw new Error(`This ${einvoiceWord(kind)} cannot be marked as sent because its e-invoice file is not valid: ${built.problems.join(" ") || "the file could not be built."}`);
    // the mark and its audit row are saved together, or not at all
    return withTx(sql, async () => {
      const done = await markSentRow(sql, kind, id, staff.name || staff.username || "", built.uuid);
      if (!done) throw new Error(`This ${einvoiceWord(kind)} is already marked as sent, or it was not found.`);
      await archiveEInvoice(sql, kind, id, built.xml); // Fix 629: the file that was marked as sent is kept
      const state = await readSentState(sql, kind, id);
      if (!state) throw new Error("The sent mark could not be saved.");
      await writeAudit(sql, staff, {
        action: "EINVOICE_MARKED_SENT", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id,
        notes: `Marked as sent to the e-invoicing provider. File id ${built.uuid}.`,
      });
      return state;
    });
  });

/** Fix 265: removes the sent mark (marked by mistake). Needs the Hi-Sec PIN and a written reason; both are kept in the audit trail. */
export const unlockEInvoice = createServerFn({ method: "POST", name: "ae-einvoice.unlockEInvoice" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string; reason: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const reason = unlockReason(data.reason);
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    requireTick(staff, "einvoiceUnlock", "You do not have the permission to unlock a sent e-invoice. An administrator ticks it in Users.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const id = String(data.id || "");
    await withTx(sql, async () => {
      const before = await clearSentRow(sql, kind, id);
      if (!before) throw new Error(`This ${einvoiceWord(kind)} is not marked as sent.`);
      await writeAudit(sql, staff, {
        action: "EINVOICE_UNLOCKED", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id,
        notes: `Sent mark removed (it was marked on ${before.sentAt.slice(0, 10)} by ${before.sentBy || "unknown"}). Reason: ${reason}`,
      });
    });
    return { ok: true };
  });


// ---------------------------------------------------------------- Fix 271: the connection to the e-invoicing provider

/**
 * The provider (Aigentrix or AZDAN) is reached by the main PC only. Its API key never reaches a window, a backup or the books database; this
 * module asks the main PC (`einvoiceProvider` of the action host) to make the call. A window that runs actions itself (all server
 * actions switched off) cannot send, and says so in plain words.
 */
type ProviderHostFn = (action: string, data?: unknown) => Promise<unknown>;
function providerHost(): ProviderHostFn {
  const value = (globalThis as { __sjmrFnHost?: () => { einvoiceProvider?: ProviderHostFn } }).__sjmrFnHost?.();
  if (!value?.einvoiceProvider || typeof window !== "undefined") throw new Error("Sending e-invoices needs the current SJMR server on the main PC. Update and restart SJMR there.");
  return value.einvoiceProvider;
}

export type ProviderConfig = { provider: string; providerLabel: string; environment: ProviderEnv; taxpayerId?: string; grantId?: string; sandboxBuyerPeppolId?: string; liveTaxpayerId?: string; liveGrantId?: string; liveBuyerPeppolId?: string; providerCompanyId: string; senderPeppolId: string; keySaved: boolean; keyHint: string; ready: boolean; receivingEnabled?: boolean; allowedProviders?: string[]; providerAllowed?: boolean; azdanSenders?: Record<string, string> };
export type ProviderStatus = ProviderConfig & { canConfigure: boolean; mainWindow: boolean; filePlan: boolean };
export type ProviderResult =
  | { ok: true; message: string; state?: ProviderDocState; submitted?: boolean }
  | { ok: false; stage: "file" | "provider"; error: string; reasons: string[] };

type StaffLike = { role?: string; permissions?: unknown };
const isConfigurer = (staff: StaffLike) => staff.role === "SUPERADMIN" || (staff.role === "ADMIN" && hasPerm(staff.permissions as never, "taxSettings", "edit", staff.role as never));

/** Settings of the connection (no key is returned: only whether one is saved and its last four characters). */
export const providerStatus = createServerFn({ method: "GET", name: "ae-einvoice.providerStatus" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ProviderStatus> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const state = (await providerHost()("status")) as ProviderConfig & { mainWindow?: boolean };
    return { ...state, mainWindow: state.mainWindow === true, canConfigure: isConfigurer(staff), filePlan: await filePlanOn(sql) };
  });

/** Saves the provider settings and, when given, the API key. Administrator, on the main PC's own window. */
export const saveProviderConfig = createServerFn({ method: "POST", name: "ae-einvoice.saveProviderConfig" })
  .middleware([authMiddleware])
  .validator((d: { provider?: string; environment?: string; taxpayerId?: string; grantId?: string; sandboxBuyerPeppolId?: string; liveTaxpayerId?: string; liveGrantId?: string; liveBuyerPeppolId?: string; providerCompanyId?: string; senderPeppolId?: string; apiKey?: string; removeKey?: boolean; confirmLive?: boolean }) => d)
  .handler(async ({ data, context }): Promise<ProviderConfig> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (!isConfigurer(staff)) throw new Error("Only an administrator can change the e-invoicing provider settings.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const saved = (await providerHost()("configure", data)) as ProviderConfig;
    const receivingEnabled = data.provider === saved.provider && data.removeKey !== true &&
      (isWafeqProvider(saved.provider) || isAzdanProvider(saved.provider));
    await withTx(sql, async () => {
      if (receivingEnabled) {
        await sql.query("update settings set einvoice_receive = true, einvoice_receive_provider = $1 where id = 'company'", [saved.provider]);
      }
      await writeAudit(sql, staff, {
        action: "EINVOICE_PROVIDER_SETTINGS", entityType: "Settings", entityId: "company",
        notes: `Provider ${saved.providerLabel}, ${saved.environment}. API key ${saved.keySaved ? "saved" : "not saved"}.${receivingEnabled ? " Supplier receiving enabled." : ""}`,
      });
    });
    return { ...saved, receivingEnabled };
  });

/** Asks the provider whether the saved key is accepted (nothing is sent). */
export const testProvider = createServerFn({ method: "POST", name: "ae-einvoice.testProvider" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ok: boolean; message: string }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (!isConfigurer(staff)) throw new Error("Only an administrator can test the e-invoicing provider connection.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const r = (await providerHost()("test")) as { ok: boolean; message?: string; error?: string };
    return { ok: r.ok === true, message: r.ok ? String(r.message || "The provider accepted the API key.") : String(r.error || "The provider did not accept the key.") };
  });

/** The last known provider state of one document, or null when it was never sent. */
export const providerDocState = createServerFn({ method: "GET", name: "ae-einvoice.providerDocState" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<ProviderDocState | null> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "view");
    const on = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0]?.einvoice_enabled === true && moduleInLicence("einvoiceAE");
    if (!on) return null;
    return readProviderState(sql, kind, String(data.id || ""));
  });

/** Fix 275: "My provider plan has no API" (default on). While on, only the e-invoice file is offered; the API actions are refused. */
export async function filePlanOn(sql: Sql): Promise<boolean> {
  const row = (await sql.query<{ einvoice_free_plan: boolean | null }>("select einvoice_free_plan from settings where id = 'company'").catch(() => []))[0];
  return row?.einvoice_free_plan !== false;
}
/** Fix 278: "Lock the document automatically when the provider approves it" (default on). */
async function autoLockOn(sql: Sql): Promise<boolean> {
  const row = (await sql.query<{ einvoice_auto_lock: boolean | null }>("select einvoice_auto_lock from settings where id = 'company'").catch(() => []))[0];
  return row?.einvoice_auto_lock !== false;
}
const FILE_PLAN_MESSAGE = "Settings say your provider plan has no API access, so e-invoices are not sent from SJMR. Save the e-invoice file (XML) and upload it at your provider. If your plan has API access, untick that setting in Settings > E-invoicing.";
async function readyConfig(): Promise<ProviderConfig> {
  const cfg = (await providerHost()("status")) as ProviderConfig;
  if (!cfg.ready) throw new Error("No provider API key is saved yet. An administrator saves it in Settings > E-invoicing, on the main PC.");
  return cfg;
}
function buildProviderFile(sql: Sql, kind: EInvoiceKind, id: string, cfg: ProviderConfig) {
  const wafeq = cfg.provider === "wafeq_live" ? "LIVE" : cfg.provider === "wafeq";
  // AZDAN’s test companies can use a routing TIN that differs from the VAT TRN on the invoice.
  const sellerEndpointTin = cfg.provider === "azdan_dev" && cfg.environment === "SANDBOX"
    ? /^0235:([0-9]{10})$/.exec(cfg.senderPeppolId)?.[1]
    : undefined;
  return loadPintAe(sql, kind, id, wafeq, sellerEndpointTin);
}
/** The number the provider knows the document by (the invoice or credit note number). */
async function documentNumber(sql: Sql, kind: EInvoiceKind, id: string): Promise<string> {
  const column = kind === "invoice" ? "invoice_no" : "credit_note_no";
  const rows = await sql.query<{ no: string | null }>(`select ${column} as no from ${einvoiceTable(kind)} where id = $1`, [id]);
  return String(rows[0]?.no || "");
}
type Found = { entryId: string; status: string; taxStatus: string };
/** Legacy provider lookup; AZDAN recovery uses the saved retry key directly in refreshProviderStatus. */
async function findAtProvider(number: string, extra: { xml?: string; key?: string; messageId?: string } = {}): Promise<Found | null> {
  if (!number && !extra.xml && !extra.messageId && !extra.key) return null;
  try {
    // Fix 468: AZDAN finds the document by the Idempotency-Key of the same file (or its network message id), not by number
    const r = (await providerHost()("findEntry", { documentId: number, ...extra })) as { ok?: boolean; entryId?: string; status?: string; taxStatus?: string };
    return r && r.ok === true && r.entryId ? { entryId: String(r.entryId), status: String(r.status || ""), taxStatus: String(r.taxStatus || "") } : null;
  } catch {
    return null;
  }
}
const reasonsOf = (r: { reasons?: unknown }): string[] => (Array.isArray(r.reasons) ? r.reasons.map((x) => String(x)).slice(0, 30) : []);

/** Checks the e-invoice file with the provider. Nothing is delivered and nothing is locked (a draft stays at the provider). */
export const checkWithProvider = createServerFn({ method: "POST", name: "ae-einvoice.checkWithProvider" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<ProviderResult> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const checker = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    requireTick(checker, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    if (await filePlanOn(sql)) throw new Error(FILE_PLAN_MESSAGE);
    const cfg = await readyConfig();
    const built = await buildProviderFile(sql, kind, String(data.id || ""), cfg);
    if (built.problems.length || !built.xml) return { ok: false, stage: "file", error: "The e-invoice file cannot be made yet.", reasons: built.problems };
    const r = (await providerHost()("submit", { xml: built.wafeqBody ?? built.xml, submit: false, expectedProvider: cfg.provider, expectedEnvironment: cfg.environment })) as { ok: boolean; error?: string; reasons?: unknown; warnings?: unknown };
    if (!r.ok) return { ok: false, stage: "provider", error: String(r.error || "The provider did not accept the file."), reasons: reasonsOf(r) };
    const notes = Array.isArray(r.warnings) && r.warnings.length ? ` It passed, with notes: ${r.warnings.map(String).slice(0, 5).join("; ")}` : "";
    return { ok: true, message: `The provider checked the file: no errors. Nothing was delivered.${notes}` };
  });

/**
 * Sends the e-invoice to the provider. Sandbox = the test network (Fix 278: approved Sandbox documents lock too when auto lock is on). Live = delivered through Peppol and
 * reported to the tax authority; once the provider accepts it the document is locked like a document marked as sent (Fix 265).
 */
export const sendToProvider = createServerFn({ method: "POST", name: "ae-einvoice.sendToProvider" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<ProviderResult> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    requireTick(staff, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    if (await filePlanOn(sql)) throw new Error(FILE_PLAN_MESSAGE);
    const cfg = await readyConfig();
    if (cfg.provider === "wafeq_live") throw new Error("This Wafeq Live connection supports validation. Use Check with provider.");
    const env: ProviderEnv = cfg.environment === "LIVE" ? "LIVE" : "SANDBOX";
    const id = String(data.id || "");
    const before = await readProviderState(sql, kind, id);
    const azdan = isAzdanProvider(cfg.provider);
    if (cfg.provider === "wafeq" && before && (before.provider !== "wafeq" || before.status !== LOCAL_FAILED)) throw new Error("A provider submission exists. Check its status before sending.");
    // Fix 486: a send with no answer is never sent again before Check submission status; a refused or failed one may be corrected and sent
    if (azdan && !azdanSendOpen(before, env)) throw new Error("This AZDAN submission has an unresolved or existing provider state. Press Check submission status before another send.");
    const allowed = sendAllowed(before, env);
    if (!allowed.ok) throw new Error(allowed.reason);
    if (env === "LIVE" && otherProviderHolds(before, cfg.provider)) throw new Error(`This ${einvoiceWord(kind)} was already sent through another provider (${before?.provider}). It is not sent again through ${cfg.providerLabel}. To correct it, issue a credit note.`);
    // Fix 905: a document that only a Sandbox test locked is free for the real send; a mark made by hand still blocks
    const testMark = env === "LIVE" && before?.env === "SANDBOX" && (await sandboxMarkOnly(sql, kind, id));
    if (env === "LIVE" && !testMark && (await readSentState(sql, kind, id))) throw new Error(`This ${einvoiceWord(kind)} is already marked as sent. It is not sent twice.`);
    const previous = before?.status === LOCAL_NOT_FOUND ? await readSubmission(sql, kind, id) : null;
    if (before?.status === LOCAL_NOT_FOUND && (!previous || previous.provider !== cfg.provider || previous.env !== env || !previous.key)) throw new Error("The original submission cannot be safely retried in this provider and environment. Check it at AZDAN.");
    const built = previous ? null : await buildProviderFile(sql, kind, id, cfg);
    if (built && (built.problems.length || !built.xml)) return { ok: false, stage: "file", error: "The e-invoice file cannot be made yet.", reasons: built.problems };
    const xml = previous?.xml || built?.wafeqBody || built?.xml || "";
    const prepared = (await providerHost()("prepareSubmission", { xml })) as { key?: string; legacyKey?: string; provider?: string; environment?: string };
    if (prepared.provider !== cfg.provider || prepared.environment !== env) throw new Error("The provider settings changed while preparing the request. Nothing was sent.");
    const key = previous?.key || String(prepared.key || "");
    // Fix 628: a request saved before Fix 628 carries the older key form (no mode in it); it stays valid for its own retry
    if (previous && prepared.key !== previous.key && !(prepared.legacyKey && prepared.legacyKey === previous.key)) throw new Error("The saved XML and retry key do not match. Nothing was sent.");
    if (azdan && !key) throw new Error("The AZDAN retry key could not be prepared. Nothing was sent.");
    const request = { number: previous?.number || await documentNumber(sql, kind, id), xml, key, uuid: previous?.uuid || built?.uuid || "" };
    if (!request.number || !request.uuid) throw new Error("The document number or e-invoice UUID is missing. Nothing was sent.");
    const claimed = await withTx(sql, async () => {
      if (!(await claimSend(sql, kind, id, cfg.provider, env, request))) return false;
      if (testMark && (await clearSentRow(sql, kind, id))) {
        await writeAudit(sql, staff, { action: "EINVOICE_UNLOCKED", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id, notes: "The lock of the Sandbox test was removed for the real send." });
      }
      return true;
    });
    if (!claimed) throw new Error("A send of this document is already under way. Press Check submission status.");
    let r: { ok: boolean; error?: string; reasons?: unknown; entryId?: string; entryStatus?: string; submitted?: boolean; duplicate?: boolean; existingStatus?: string; warnings?: unknown };
    try {
      r = (await providerHost()("submit", { xml, key, submit: true, expectedProvider: cfg.provider, expectedEnvironment: env })) as typeof r;
    } catch (err) {
      if (!azdan && cfg.provider !== "wafeq") await failSend(sql, kind, id, err instanceof Error ? err.message : "The send failed.");
      throw err;
    }
    if (r.duplicate === true) {
      // Fix 272: the provider already holds a document with this number (it went through earlier, or an earlier answer was lost).
      // Nothing was sent again; SJMR takes over what the provider says (a document is locked only when Refresh status reads it approved).
      // Fix 468: AZDAN names the earlier transaction in its answer; otherwise look it up
      const found = r.entryId ? { entryId: String(r.entryId), status: String(r.existingStatus || ""), taxStatus: "" } : await findAtProvider(azdan ? "" : request.number, { xml, key }); // Fix 486: AZDAN by the saved key, never the number
      const status = found?.status || String(r.existingStatus || "SUBMITTED");
      const note = "The provider already had this document number, so nothing was sent again.";
      try {
        await withTx(sql, async () => {
          await saveProviderState(sql, kind, id, { provider: cfg.provider, env, entryId: found?.entryId || "", status, taxStatus: found?.taxStatus, message: note, uuid: azdan ? request.uuid : "" });
          await archiveEInvoice(sql, kind, id, xml);
          await writeAudit(sql, staff, {
            action: "EINVOICE_ALREADY_AT_PROVIDER", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id,
            notes: `The provider (${cfg.providerLabel}, ${env}) already had this document number. Status ${status}.${found?.entryId ? ` Entry ${found.entryId}.` : ""}`,
          });
        });
      } catch (err) {
        throw new Error(`The provider already has this document, but SJMR could not save its state: ${err instanceof Error ? err.message : "error"}. Press Refresh status.`, { cause: err });
      }
      const state = await readProviderState(sql, kind, id);
      return { ok: true, message: `${note} ${statusWords(status)}.`, state: state || undefined, submitted: true };
    }
    if (!r.ok) {
      const error = String(r.error || "The provider did not accept the file.");
      // Fix 486: AZDAN refused it (nothing recorded, or only a FAILED transaction): the document may be corrected and sent again.
      // An unsure answer (network, 5xx) keeps "sending" until Check submission status finds the saved key or confirms a 404.
      if ((!azdan && cfg.provider !== "wafeq") || (r as { definitive?: boolean }).definitive === true) await failSend(sql, kind, id, error);
      else return { ok: false, stage: "provider", error: `${error} Press Check submission status before sending again.`, reasons: reasonsOf(r) };
      return { ok: false, stage: "provider", error, reasons: reasonsOf(r) };
    }
    const entryId = String(r.entryId || "");
    const submitted = r.submitted === true;
    const status = String(r.entryStatus || (submitted ? "SUBMITTED" : "DRAFT"));
    const message = submitted ? "" : "The provider saved the document but did not start sending it. Check that the company is registered on Peppol at the provider.";
    try {
      await withTx(sql, async () => {
        await saveProviderState(sql, kind, id, { provider: cfg.provider, env, entryId, status, message, uuid: azdan ? request.uuid : "" });
        await archiveEInvoice(sql, kind, id, xml); // Fix 629: the exact request the provider accepted is kept
        await writeAudit(sql, staff, {
          action: "EINVOICE_SENT_TO_PROVIDER", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id,
          notes: `Sent to ${cfg.providerLabel} (${env}). Entry ${entryId || "-"}, status ${status}. File id ${request.uuid}.`,
        });
      });
    } catch (err) {
      throw new Error(`The provider accepted the document (entry ${entryId || "unknown"}), but SJMR could not save its state: ${err instanceof Error ? err.message : "error"}. Do not send it again. Press Refresh status.`, { cause: err });
    }
    const state = await readProviderState(sql, kind, id);
    const notes = Array.isArray(r.warnings) && r.warnings.length ? ` Notes from the provider: ${r.warnings.map(String).slice(0, 5).join("; ")}` : "";
    return { ok: true, message: (submitted ? "The provider accepted the e-invoice." : message) + notes, state: state || undefined, submitted };
  });

/** Reads the provider's current status of a sent document and stores it. */
export const refreshProviderStatus = createServerFn({ method: "POST", name: "ae-einvoice.refreshProviderStatus" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<ProviderResult> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    if (await filePlanOn(sql)) throw new Error(FILE_PLAN_MESSAGE);
    const id = String(data.id || "");
    const before = await readProviderState(sql, kind, id);
    if (!before) return { ok: false, stage: "provider", error: "This document has no provider entry yet. Send it first.", reasons: [] };
    const current = (await providerHost()("status")) as ProviderConfig;
    if (before.provider && before.provider !== current.provider) return { ok: false, stage: "provider", error: `This document was sent through ${before.provider}. Choose that provider in Settings > E-invoicing to read its status.`, reasons: [] };
    if (before.env && before.env !== current.environment) return { ok: false, stage: "provider", error: `This submission used ${before.env}. Choose the same environment in Settings before checking its status.`, reasons: [] };
    const azdan = isAzdanProvider(before.provider);
    const request = azdan || before.provider === "wafeq" ? await readSubmission(sql, kind, id) : null;
    let entryId = before.entryId;
    if (!entryId && before.provider === "wafeq" && before.status === LOCAL_SENDING) {
      requireTick(staff, "einvoiceSend", "Sending permission is required to recover this Wafeq submission.");
      if (!request?.key || !request.xml) throw new Error("Missing saved Wafeq request. Check the Sandbox portal.");
      const replay = await providerHost()("submit", { xml: request.xml, key: request.key, submit: true, expectedProvider: before.provider, expectedEnvironment: before.env }) as { ok: boolean; entryId?: string; error?: string };
      if (!replay.ok || !replay.entryId) return { ok: false, stage: "provider", error: replay.error || "Check the original submission in Wafeq Sandbox.", reasons: [] };
      entryId = replay.entryId;
    }
    if (!entryId && before.provider === "wafeq") throw new Error("No accepted Wafeq document ID is available.");
    if (!entryId) {
      if (azdan) {
        if (!request?.key || !request.xml) {
          // Fix 486: sent before the request was saved. The key of today's file is tried (the same file has the same key); a 404 there
          // proves nothing (the file may have changed), so the document is not marked "not found". Never searched by number.
          let xml: string;
          // Fix 628: the same file as it was sent (on the AZDAN test server the assigned test sender is in it)
          try { xml = (await buildProviderFile(sql, kind, id, current)).xml || ""; } catch { xml = ""; }
          const legacy = xml ? ((await providerHost()("findEntry", { documentId: "", xml, expectedProvider: before.provider, expectedEnvironment: before.env })) as { ok?: boolean; entryId?: string }) : null;
          if (!legacy?.ok || !legacy.entryId) return { ok: false, stage: "provider", error: "This older attempt has no saved XML and retry key. Check its transaction manually in AZDAN; the invoice number cannot be searched reliably.", reasons: [] };
          entryId = String(legacy.entryId);
        } else {
          // Fix 486: the number stays on this PC: AZDAN is asked only by the saved retry key
          const lookup = (await providerHost()("findEntry", { documentId: "", xml: request.xml, key: request.key, expectedProvider: before.provider, expectedEnvironment: before.env })) as { ok?: boolean; notFound?: boolean; entryId?: string; error?: string };
          if (!lookup.ok || !lookup.entryId) {
            if (lookup.notFound && before.status === LOCAL_FAILED) return { ok: false, stage: "provider", error: "AZDAN recorded nothing for the refused send. Correct the document if needed and send it again.", reasons: [] };
            if (lookup.notFound) await markSubmissionNotFound(sql, kind, id, request.key);
            return { ok: false, stage: "provider", error: lookup.notFound ? "AZDAN has no transaction for the saved key. Send again will reuse the exact same XML and key." : String(lookup.error || "AZDAN could not confirm the submission. Try checking again; do not send a new file."), reasons: [] };
          }
          entryId = String(lookup.entryId);
        }
      } else {
        let xml: string;
        try { xml = (await loadPintAe(sql, kind, id)).xml || ""; } catch { xml = ""; }
        const found = await findAtProvider(await documentNumber(sql, kind, id), { xml });
        if (!found) return { ok: false, stage: "provider", error: "The provider entry could not be found. Check again before sending.", reasons: [] };
        entryId = found.entryId;
      }
    }
    const r = (await providerHost()("entryStatus", { entryId, kind })) as { ok: boolean; error?: string; status?: string; taxStatus?: string; message?: string; environment?: string };
    if (!r.ok) return { ok: false, stage: "provider", error: String(r.error || "The provider did not answer."), reasons: [] };
    // Fix 628: an AZDAN transaction of the other mode (test instead of production, or the reverse) never stands for this document
    const wantEnv = before.env === "LIVE" ? "production" : "test";
    if (azdan && r.environment && r.environment !== wantEnv) {
      return { ok: false, stage: "provider", error: `AZDAN transaction ${entryId} is a ${r.environment} transaction, but this ${einvoiceWord(kind)} was sent in ${before.env === "LIVE" ? "Live" : "Sandbox"} mode. Nothing was saved or locked. Ask AZDAN to check it.`, reasons: [] };
    }
    // Fix 906: a real (Live) e-invoice that the provider approved is always locked, with every provider, whatever the switch says and whoever reads it
    const real = before.env === "LIVE";
    // Fix 628: only a user who may send e-invoices locks a Sandbox one; anyone with edit rights may still read the status
    let mayLock = true;
    try { requireTick(staff, "einvoiceSend", ""); } catch { mayLock = false; }
    const status = String(r.status || before.status);
    const taxStatus = String(r.taxStatus || "");
    let locked = false;
    await withTx(sql, async () => {
      await saveProviderState(sql, kind, id, { provider: before.provider, env: before.env === "LIVE" ? "LIVE" : "SANDBOX", entryId, status, taxStatus, message: String(r.message || ""), uuid: request?.uuid || "" });
      // Fix 278: approval includes successful reporting-only submissions for the provider that supports that route.
      if ((mayLock || real) && providerApproved({ provider: before.provider, status, taxStatus }) && (real || (await autoLockOn(sql)))) {
        let uuid: string;
        try {
          uuid = request?.uuid || (await loadPintAe(sql, kind, id)).uuid || "";
        } catch {
          uuid = "";
        }
        locked = await markSentRow(sql, kind, id, staff.name || staff.username || "", uuid);
        if (locked) {
          await writeAudit(sql, staff, {
            action: "EINVOICE_AUTO_LOCKED", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id,
            notes: `Locked automatically: ${before.provider} (${before.env === "LIVE" ? "Live" : "Sandbox"}) reports ${status}. Entry ${entryId || "-"}.`,
          });
        }
      }
    });
    const state = await readProviderState(sql, kind, id);
    const lockNote = !locked && !mayLock && !real && providerApproved({ provider: before.provider, status, taxStatus }) ? ` It is not locked yet: a user with the "send e-invoices" permission must read the status again to lock it.` : "";
    return { ok: true, message: (locked ? `The status was read from the provider. This ${einvoiceWord(kind)} is now locked.` : "The status was read from the provider.") + lockNote, state: state || undefined };
  });

// ---------------------------------------------------------------- Fix 629: the e-invoice archive (MD 243 Art. 11, guidelines 5.4)

export type EInvoiceArchiveRow = {
  kind: EInvoiceKind; no: string; date: string; customer: string; fileName: string; content: string;
  provider: string; env: string; entryId: string; status: string; taxStatus: string; sentAt: string; archivedAt: string; uuid: string;
};

/** The e-invoices kept for the record (document date from / to, at most 2,000), with their provider state. Changes nothing. */
export const einvoiceArchive = createServerFn({ method: "GET", name: "ae-einvoice.einvoiceArchive" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }): Promise<{ rows: EInvoiceArchiveRow[]; more: boolean }> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
    const from = day(data.from) || "1900-01-01";
    const to = day(data.to) || "2999-12-31";
    if (from > to) throw new Error("The From date is after the To date.");
    const LIMIT = 2000;
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : "");
    const pick = async (kind: EInvoiceKind) => {
      const table = einvoiceTable(kind);
      const noCol = kind === "invoice" ? "invoice_no" : "credit_note_no";
      const dateCol = kind === "invoice" ? "invoice_date" : "credit_date";
      return sql.query<Record<string, unknown>>(
        `select d.${noCol} as no, d.${dateCol}::text as d, c.name as customer, d.einvoice_archive_xml as content, d.einvoice_archived_at as archived_at,
                d.einvoice_provider as provider, d.einvoice_env as env, d.einvoice_entry_id as entry_id, d.einvoice_status as status,
                d.einvoice_tax_status as tax_status, d.einvoice_sent_at as sent_at, d.einvoice_uuid as uuid
           from ${table} d left join customers c on c.id = d.customer_id
          where d.einvoice_archive_xml is not null and d.${dateCol} between $1::date and $2::date
          order by d.${dateCol}, d.${noCol} limit ${LIMIT + 1}`,
        [from, to],
      ).then((rows) => rows.map((r): EInvoiceArchiveRow => {
        const content = String(r.content || "");
        const safe = String(r.no || "document").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
        return {
          kind, no: String(r.no || ""), date: String(r.d || "").slice(0, 10), customer: String(r.customer || ""),
          fileName: `${kind === "invoice" ? "invoices" : "credit-notes"}/${safe}.${content.trimStart().startsWith("{") ? "json" : "xml"}`,
          content, provider: String(r.provider || ""), env: String(r.env || ""), entryId: String(r.entry_id || ""), status: String(r.status || ""),
          taxStatus: String(r.tax_status || ""), sentAt: iso(r.sent_at), archivedAt: iso(r.archived_at), uuid: String(r.uuid || ""),
        };
      }));
    };
    const all = [...(await pick("invoice")), ...(await pick("credit-note"))];
    return { rows: all.slice(0, LIMIT), more: all.length > LIMIT };
  });

// ---------------------------------------------------------------- Fix 630: the credit note reason code of the e-credit note (BTAE-03)

export type CreditReasonState = { code: string; chosen: boolean; editable: boolean; reasons: Array<{ code: string; label: string }> };

/** The reason code the e-credit note carries: the one chosen on the note, else the one guessed from its reason text. */
export const creditReasonState = createServerFn({ method: "GET", name: "ae-einvoice.creditReasonState" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }): Promise<CreditReasonState> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "creditNotes", "view");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const id = String(data.id || "");
    const row = (await sql.query<{ reason: string | null; code: string | null }>("select reason, to_jsonb(n)->>'einvoice_reason_code' as code from credit_notes n where id = $1", [id]))[0];
    if (!row) throw new Error("The credit note was not found.");
    const chosen = cleanCreditReason(row.code);
    const locked = Boolean(await readSentState(sql, "credit-note", id)) || !sendAllowed(await readProviderState(sql, "credit-note", id), "LIVE").ok;
    return { code: chosen || creditReasonCode(row.reason), chosen: Boolean(chosen), editable: !locked, reasons: CREDIT_REASONS.map((r) => ({ ...r })) };
  });

/** Saves the reason code of a credit note's e-credit note. Refused once it was sent or is with the provider. */
export const saveCreditReason = createServerFn({ method: "POST", name: "ae-einvoice.saveCreditReason" })
  .middleware([authMiddleware])
  .validator((d: { id: string; code: string }) => d)
  .handler(async ({ data, context }): Promise<CreditReasonState> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "creditNotes", "edit");
    assertUaeBooks("E-invoicing");
    await requireEinvoiceOn(sql);
    const id = String(data.id || "");
    const code = cleanCreditReason(data.code);
    if (String(data.code || "").trim() && !code) throw new Error("Choose a reason from the official list.");
    await withTx(sql, async () => {
      if (await readSentState(sql, "credit-note", id)) throw new Error("This credit note is already sent as an e-credit note. Its reason code cannot change.");
      const allowed = sendAllowed(await readProviderState(sql, "credit-note", id), "LIVE");
      if (!allowed.ok) throw new Error("This credit note is with the provider. Its reason code cannot change.");
      const r = await sql.query<{ id: string }>("update credit_notes set einvoice_reason_code = $2 where id = $1 returning id", [id, code || null]);
      if (!r.length) throw new Error("The credit note was not found.");
      await writeAudit(sql, staff, { action: "EINVOICE_CREDIT_REASON", entityType: "CreditNote", entityId: id, notes: `E-credit note reason code: ${code || "guessed from the reason text"}.` });
    });
    const row = (await sql.query<{ reason: string | null }>("select reason from credit_notes where id = $1", [id]))[0];
    return { code: code || creditReasonCode(row?.reason), chosen: Boolean(code), editable: true, reasons: CREDIT_REASONS.map((r) => ({ ...r })) };
  });
