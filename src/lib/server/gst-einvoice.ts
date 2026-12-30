import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { requireModule, requireTick, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { usesComponentTax } from "@/lib/gst-context";
import { einvoiceTable, einvoiceWord, type EInvoiceKind } from "@/lib/einvoice-lock";
import { markSentRow, readSentState } from "@/lib/server/einvoice-lock";
import { claimSend, failSend, readProviderState, saveProviderState } from "@/lib/server/einvoice-provider-rows";
import type { ProviderDocState } from "@/lib/einvoice-provider";
import { buildIrnForDoc } from "@/lib/server/gst-returns";
import { emptyGstExtra, normalizeGstExtra } from "@/lib/gst-extra";
import { moduleInLicence } from "@/lib/module-flags";
import { applySandbox, type SandboxDoc } from "@/lib/gst-sandbox";
import { ewayBody, portalDay, type EwayInput } from "@/lib/eway-bill";
import { parseGstin } from "@/lib/tax/packs/in/gstin";

/**
 * Fix 362: India GST e-invoice sent to the e-invoice portal (IRP) through the company's GSP (WhiteBooks). The main PC holds the
 * credentials and makes the call (desktop/gst-einvoice.mjs). A new IRN, Ack number, Ack date and the signed QR code are stored with
 * the document; the document is then locked (an IRN document is corrected by a credit note, as the GST rules say).
 */

export type GstPortalStatus = {
  enabled: boolean;
  ready: boolean;
  environment: "SANDBOX" | "LIVE";
  canConfigure: boolean;
  mainWindow: boolean;
  providerLabel: string;
  email: string; username: string; ipAddress: string; sandboxGstin: string; sandboxBuyerGstin: string;
  clientIdSaved: boolean; clientSecretSaved: boolean; passwordSaved: boolean; clientIdHint: string;
};
export type GstPortalResult = { ok: true; message: string; state?: ProviderDocState } | { ok: false; stage: "file" | "portal"; error: string; reasons?: string[] };

const NOT_INDIA = "The e-invoice portal is only for an India GST company.";
const NOT_LICENSED = "E-invoicing through the GST portal is not included in your licence.";
const OFF = "Turn on \"My company reports invoices to the e-invoice portal\" in Settings > E-invoicing first.";
export const GST_PORTAL_STATUS_WORDS: Record<string, string> = { IRN_GENERATED: "IRN generated at the e-invoice portal" };

type HostFn = (action: string, data?: unknown) => Promise<unknown>;
function portalHost(): HostFn {
  const value = (globalThis as { __sjmrFnHost?: () => { gstEinvoice?: HostFn } }).__sjmrFnHost?.();
  if (!value?.gstEinvoice || typeof window !== "undefined") throw new Error("Sending e-invoices needs the current SJMR server on the main PC. Update and restart SJMR there.");
  return value.gstEinvoice;
}
type StaffLike = { role?: string; permissions?: unknown };
const isConfigurer = (staff: StaffLike) => staff.role === "SUPERADMIN" || (staff.role === "ADMIN" && hasPerm(staff.permissions as never, "taxSettings", "edit", staff.role as never));
const kindOf = (raw: unknown): EInvoiceKind => {
  if (raw !== "invoice" && raw !== "credit-note") throw new Error("Unknown document kind");
  return raw;
};
async function portalOn(sql: Sql): Promise<boolean> {
  const row = (await sql.query<{ gst_einvoice_applicable: boolean | null }>("select gst_einvoice_applicable from settings where id = 'company'").catch(() => []))[0];
  return row?.gst_einvoice_applicable === true && moduleInLicence("einvoiceIN"); // Fix 366: also needs the licence module
}
const offText = () => (moduleInLicence("einvoiceIN") ? OFF : NOT_LICENSED);
async function companyGstin(sql: Sql): Promise<string> {
  return asStr((await sql.query<{ vat_trn: string | null }>("select vat_trn from settings where id = 'company'"))[0]?.vat_trn).trim().toUpperCase();
}

/** Settings state. Only an administrator sees the connection details (never a secret); other users see whether sending is ready. */
export const gstPortalStatus = createServerFn({ method: "GET", name: "gst-einvoice.gstPortalStatus" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<GstPortalStatus> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "view");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    const enabled = await portalOn(sql);
    const s = (await portalHost()("status")) as Record<string, unknown> & { mainWindow?: boolean };
    const canConfigure = isConfigurer(staff);
    return {
      enabled, ready: s.ready === true, environment: s.environment === "LIVE" ? "LIVE" : "SANDBOX", canConfigure, mainWindow: s.mainWindow === true,
      providerLabel: asStr(s.providerLabel),
      email: canConfigure ? asStr(s.email) : "", sandboxGstin: canConfigure ? asStr(s.sandboxGstin) : "", sandboxBuyerGstin: canConfigure ? asStr(s.sandboxBuyerGstin) : "", username: canConfigure ? asStr(s.username) : "", ipAddress: canConfigure ? asStr(s.ipAddress) : "",
      clientIdSaved: canConfigure && s.clientIdSaved === true, clientSecretSaved: canConfigure && s.clientSecretSaved === true, passwordSaved: canConfigure && s.passwordSaved === true,
      clientIdHint: canConfigure ? asStr(s.clientIdHint) : "",
    };
  });

export const saveGstPortalConfig = createServerFn({ method: "POST", name: "gst-einvoice.saveGstPortalConfig" })
  .middleware([authMiddleware])
  .validator((d: { environment?: string; email?: string; username?: string; ipAddress?: string; sandboxGstin?: string; sandboxBuyerGstin?: string; clientId?: string; clientSecret?: string; password?: string; removeAll?: boolean; confirmLive?: boolean }) => d)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (!isConfigurer(staff)) throw new Error("Only an administrator can change the e-invoice portal connection.");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    const saved = (await portalHost()("configure", data)) as { environment?: string; ready?: boolean };
    await writeAudit(sql, staff, { action: "GST_PORTAL_SETTINGS", entityType: "Settings", entityId: "company", notes: `E-invoice portal connection (${saved.environment || "SANDBOX"}) ${data.removeAll ? "credentials removed" : "saved"}. Credentials are never written here.` });
    return { ok: true };
  });

/** Signs in to the portal to check the saved credentials (nothing is created). */
export const testGstPortal = createServerFn({ method: "POST", name: "gst-einvoice.testGstPortal" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ok: boolean; message: string }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (!isConfigurer(staff)) throw new Error("Only an administrator can test the e-invoice portal connection.");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    const cfg = (await portalHost()("status")) as { environment?: string; sandboxGstin?: string };
    const r = (await portalHost()("test", { gstin: cfg.environment !== "LIVE" && cfg.sandboxGstin ? cfg.sandboxGstin : await companyGstin(sql) })) as { ok: boolean; message?: string; error?: string };
    return { ok: r.ok === true, message: r.ok ? asStr(r.message) : asStr(r.error) || "The portal did not accept the credentials." };
  });

/** The portal state of one document (IRN etc.), or null when it was never sent. */
export const gstPortalDocState = createServerFn({ method: "GET", name: "gst-einvoice.gstPortalDocState" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<ProviderDocState | null> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "view");
    if (!usesComponentTax() || !(await portalOn(sql))) return null;
    const st = await readProviderState(sql, kind, String(data.id || ""));
    return st && st.provider === "whitebooks" ? st : null;
  });

/** Stores the acknowledgement with the document (the invoice's GST details get IRN / Ack no / Ack date / signed QR). */
async function storeAck(sql: Sql, kind: EInvoiceKind, id: string, ack: { irn: string; ackNo: string; ackDate: string; signedQr: string }): Promise<void> {
  if (kind !== "invoice") return;
  const rows = await sql.query<{ data: string }>("select data from gst_doc_extra where doc_type = 'invoice' and doc_id = $1", [id]).catch(() => []);
  let current = emptyGstExtra();
  try { if (rows[0]) current = normalizeGstExtra(JSON.parse(asStr(rows[0].data))); } catch { /* an unreadable old text is replaced */ }
  const next = normalizeGstExtra({ ...current, irn: ack.irn, ackNo: ack.ackNo, ackDate: ack.ackDate.slice(0, 10), signedQr: ack.signedQr });
  await sql.query(
    `insert into gst_doc_extra (doc_type, doc_id, data, updated_at) values ('invoice', $1, $2, now())
     on conflict (doc_type, doc_id) do update set data = excluded.data, updated_at = now()`,
    [id, JSON.stringify(next)],
  );
}

/**
 * Fix 365: "Check before sending". Builds the same file as the send (and, in Sandbox, the same test values) and runs SJMR's own checks.
 * Nothing is sent and nothing is saved. The portal has no test-only call, so the portal's own checks can only run on a real send;
 * these checks catch the usual causes of a refusal first (GSTIN, pincode and state, tax type).
 */
export const checkGstEinvoice = createServerFn({ method: "GET", name: "gst-einvoice.checkGstEinvoice" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<{ ok: boolean; problems: string[]; notes: string[] }> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "view");
    requireTick(staff, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    if (!(await portalOn(sql))) throw new Error(offText());
    const status = (await portalHost()("status")) as { environment?: string; sandboxGstin?: string; sandboxBuyerGstin?: string };
    const built = await buildIrnForDoc(sql, { kind, id: String(data.id || "") });
    const problems = [...built.problems];
    const notes: string[] = [];
    if (built.doc && status.environment !== "LIVE" && status.sandboxGstin) {
      const t = applySandbox(built.doc as SandboxDoc, { sellerGstin: status.sandboxGstin, buyerGstin: status.sandboxBuyerGstin || undefined });
      problems.push(...t.problems);
      notes.push(...t.notes.map((n) => `Test portal: ${n}`));
    }
    return { ok: problems.length === 0, problems, notes };
  });

/** What the portal says about a GSTIN (Fix 367). Shown on the customer and vendor forms; nothing is saved. */
export type GstinCheck =
  | { ok: true; gstin: string; legalName: string; tradeName: string; status: string; active: boolean; blocked: boolean; taxpayerType: string; stateCode: string; address: string; city: string; pin: string; registered: string; cancelled: string; sandbox: boolean; verdict: string }
  | { ok: false; error: string };

export const verifyGstin = createServerFn({ method: "GET", name: "gst-einvoice.verifyGstin" })
  .middleware([authMiddleware])
  .validator((d: { gstin: string; party: "customer" | "vendor" }) => d)
  .handler(async ({ data, context }): Promise<GstinCheck> => {
    const sql = await appSql();
    // a lookup changes nothing; whoever may edit the list may use it
    await requireModule(sql, context.userId, data.party === "vendor" ? "vendors" : "customers", "edit");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    if (!(await portalOn(sql))) throw new Error(offText());
    const look = asStr(data.gstin).trim().toUpperCase();
    const parsed = parseGstin(look);
    if (!parsed.ok) return { ok: false, error: `This GSTIN is not valid: ${parsed.error}` };
    const status = (await portalHost()("status")) as { ready?: boolean; environment?: string; sandboxGstin?: string };
    if (status.ready !== true) return { ok: false, error: "The e-invoice portal connection is not complete yet (Settings > E-invoicing, on the main PC)." };
    const sandbox = status.environment !== "LIVE";
    const own = sandbox && status.sandboxGstin ? status.sandboxGstin : await companyGstin(sql);
    const r = (await portalHost()("gstin", { look, gstin: own })) as { ok: boolean; error?: string; notFound?: boolean } & Record<string, unknown>;
    if (!r.ok) {
      const hint = sandbox ? " The test portal knows only its own test GSTINs: check real customers in Live mode." : "";
      return { ok: false, error: `${asStr(r.error) || "The portal did not give details for this GSTIN."}${hint}` };
    }
    const active = r.active === true;
    const blocked = r.blocked === true;
    const verdict = active ? (blocked ? "Active, but blocked for e-invoicing by the portal." : "Active: this GSTIN can be used on invoices.") : `Not active (status ${asStr(r.status) || "unknown"}${asStr(r.cancelled) ? `, cancelled ${asStr(r.cancelled)}` : ""}). Do not issue a GST invoice to it before the customer confirms.`;
    const mine = (k: string) => asStr(r[k]);
    return {
      ok: true, gstin: mine("gstin") || look, legalName: mine("legalName"), tradeName: mine("tradeName"), status: mine("status"), active, blocked, taxpayerType: mine("taxpayerType"),
      stateCode: mine("stateCode"), address: mine("address"), city: mine("city"), pin: mine("pin"), registered: mine("registered"), cancelled: mine("cancelled"), sandbox, verdict,
    };
  });

/**
 * Sends one saved invoice or credit note to the e-invoice portal. The file is checked first (the same checks as the e-invoice file
 * download); only a valid document is sent. When the portal answers, the IRN is saved with the document in one step and the
 * document is locked. A document the portal already holds is read back, never created twice.
 */
export const sendGstEinvoice = createServerFn({ method: "POST", name: "gst-einvoice.sendGstEinvoice" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }): Promise<GstPortalResult> => {
    const sql = await appSql();
    const kind = kindOf(data.kind);
    const staff = await requireModule(sql, context.userId, kind === "invoice" ? "invoices" : "creditNotes", "edit");
    requireTick(staff, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    if (!(await portalOn(sql))) throw new Error(offText());
    const status = (await portalHost()("status")) as { ready?: boolean; environment?: string; sandboxGstin?: string; sandboxBuyerGstin?: string };
    if (status.ready !== true) throw new Error("The e-invoice portal connection is not complete yet. An administrator fills it in under Settings > E-invoicing, on the main PC.");
    const env = status.environment === "LIVE" ? "LIVE" : "SANDBOX";
    const id = String(data.id || "");
    if (await readSentState(sql, kind, id)) throw new Error(`This ${einvoiceWord(kind)} already has an IRN. It is not sent twice. Make a credit note to correct it.`);
    const built = await buildIrnForDoc(sql, { kind, id });
    if (built.problems.length || !built.doc) return { ok: false, stage: "file", error: "The e-invoice cannot be made yet.", reasons: built.problems };
    // Sandbox only: WhiteBooks' test GSTINs are not real GSTIN formats, so SJMR's own checks use the company's valid GSTIN and the
    // file sent to the test portal carries the test GSTIN instead (Live always sends the company's own GSTIN).
    let fileDoc = built.doc as SandboxDoc;
    if (env === "SANDBOX" && status.sandboxGstin) {
      const t = applySandbox(fileDoc, { sellerGstin: status.sandboxGstin, buyerGstin: status.sandboxBuyerGstin || undefined });
      if (t.problems.length) return { ok: false, stage: "file", error: "The test file cannot be made consistent, so nothing was sent.", reasons: t.problems };
      fileDoc = t.doc;
    }
    const doc = fileDoc as { SellerDtls?: { Gstin?: string } };
    const seller = asStr(doc.SellerDtls?.Gstin) || (await companyGstin(sql));
    if (!(await claimSend(sql, kind, id, "whitebooks", env))) throw new Error("A send of this document is already under way. Wait a minute, then open the document again.");
    let r: { ok: boolean; error?: string; irn?: string; ackNo?: string; ackDate?: string; signedQr?: string; duplicate?: boolean; networkLost?: boolean };
    try {
      r = (await portalHost()("generate", { doc: fileDoc, gstin: seller })) as typeof r;
    } catch (err) {
      await failSend(sql, kind, id, err instanceof Error ? err.message : "The send failed.");
      throw err;
    }
    if (!r.ok || !r.irn) {
      const error = asStr(r.error) || "The portal did not accept the e-invoice.";
      await failSend(sql, kind, id, r.networkLost === true ? `${error} The portal may have received it: open the document again and press Send once more (a document already at the portal is read back, not created twice).` : error);
      return { ok: false, stage: "portal", error: r.networkLost === true ? `${error} The portal may have received it. Send again: a document the portal already holds is read back, not created twice.` : error };
    }
    const ack = { irn: asStr(r.irn), ackNo: asStr(r.ackNo), ackDate: asStr(r.ackDate), signedQr: asStr(r.signedQr) };
    try {
      await withTx(sql, async () => {
        await saveProviderState(sql, kind, id, { provider: "whitebooks", env, entryId: ack.irn, status: "IRN_GENERATED", message: r.duplicate ? "The portal already had this document; its IRN was read back." : `Ack ${ack.ackNo} ${ack.ackDate}`.trim() });
        await markSentRow(sql, kind, id, staff.name || staff.username || "", ack.irn);
        await storeAck(sql, kind, id, ack);
        await writeAudit(sql, staff, {
          action: "GST_EINVOICE_IRN", entityType: kind === "invoice" ? "Invoice" : "CreditNote", entityId: id, entityNo: built.number,
          notes: `${r.duplicate ? "IRN read back from" : "IRN generated at"} the e-invoice portal (${env}). IRN ${ack.irn}, Ack ${ack.ackNo || "-"}.`,
        });
      });
    } catch (err) {
      throw new Error(`The portal created the IRN ${ack.irn}, but SJMR could not save it: ${err instanceof Error ? err.message : "error"}. Do not make it again: press Send once more and the IRN is read back.`, { cause: err });
    }
    const state = await readProviderState(sql, kind, id);
    return { ok: true, message: r.duplicate ? "The portal already had this document. Its IRN was read back and saved." : "The e-invoice was accepted. The IRN, Ack number and QR code are saved with the document.", state: state || undefined };
  });

/**
 * Fix 364: makes the e-way bill of an invoice that already has its IRN (the portal builds it from the IRN and the transport details).
 * The e-way bill number and date are saved in the invoice's GST details and print on the layouts. An e-way bill the portal already holds
 * for this IRN is read back, never made twice.
 */
export const generateEwayBill = createServerFn({ method: "POST", name: "gst-einvoice.generateEwayBill" })
  .middleware([authMiddleware])
  .validator((d: { id: string } & Omit<EwayInput, "irn">) => d)
  .handler(async ({ data, context }): Promise<{ ok: true; message: string; ewayNo: string; ewayDate: string; validTill: string } | { ok: false; error: string }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "edit");
    requireTick(staff, "einvoiceSend", "You do not have the permission to send or mark e-invoices. An administrator ticks it in Users.");
    if (!usesComponentTax()) throw new Error(NOT_INDIA);
    if (!(await portalOn(sql))) throw new Error(offText());
    const status = (await portalHost()("status")) as { ready?: boolean; environment?: string; sandboxGstin?: string };
    if (status.ready !== true) throw new Error("The e-invoice portal connection is not complete yet. An administrator fills it in under Settings > E-invoicing, on the main PC.");
    const id = String(data.id || "");
    const state = await readProviderState(sql, "invoice", id);
    if (!state || state.provider !== "whitebooks" || state.status !== "IRN_GENERATED" || !state.entryId) throw new Error("This invoice has no IRN yet. Send it to the e-invoice portal first.");
    const rows = await sql.query<{ data: string }>("select data from gst_doc_extra where doc_type = 'invoice' and doc_id = $1", [id]).catch(() => []);
    let extra = emptyGstExtra();
    try { if (rows[0]) extra = normalizeGstExtra(JSON.parse(asStr(rows[0].data))); } catch { /* an unreadable old text is replaced */ }
    if (extra.eWayNo) throw new Error(`This invoice already has the e-way bill ${extra.eWayNo}.`);
    const checked = ewayBody({ ...data, irn: state.entryId });
    if (!checked.ok) return { ok: false, error: checked.problem };
    const inv = (await sql.query<{ invoice_no: string | null }>("select invoice_no from invoices where id = $1", [id]))[0];
    const seller = status.environment !== "LIVE" && status.sandboxGstin ? status.sandboxGstin : await companyGstin(sql);
    const r = (await portalHost()("ewayBill", { body: checked.body, gstin: seller })) as { ok: boolean; error?: string; ewbNo?: string; ewbDate?: string; validTill?: string; duplicate?: boolean; networkLost?: boolean };
    if (!r.ok || !r.ewbNo) {
      const error = asStr(r.error) || "The portal did not make the e-way bill.";
      return { ok: false, error: r.networkLost === true ? `${error} The portal may have made it: press Generate again and it is read back, not made twice.` : error };
    }
    const day = portalDay(asStr(r.ewbDate));
    try {
      await withTx(sql, async () => {
        const next = normalizeGstExtra({ ...extra, eWayNo: asStr(r.ewbNo), eWayDate: day, eWayValidTill: asStr(r.validTill), eWayGenerated: asStr(r.ewbDate), eWayDistance: String(Math.max(0, Math.floor(Number((checked.body as { Distance?: number }).Distance) || 0))), eWayMode: String((checked.body as { TransMode?: string | number }).TransMode ?? ""), vehicleNo: asStr((checked.body as { VehNo?: string }).VehNo) || extra.vehicleNo });
        await sql.query(
          `insert into gst_doc_extra (doc_type, doc_id, data, updated_at) values ('invoice', $1, $2, now())
           on conflict (doc_type, doc_id) do update set data = excluded.data, updated_at = now()`,
          [id, JSON.stringify(next)],
        );
        await writeAudit(sql, staff, { action: "GST_EWAY_BILL", entityType: "Invoice", entityId: id, entityNo: asStr(inv?.invoice_no), notes: `${r.duplicate ? "E-way bill read back from" : "E-way bill made at"} the e-invoice portal (${status.environment === "LIVE" ? "Live" : "Sandbox"}). E-way bill ${asStr(r.ewbNo)}${asStr(r.validTill) ? `, valid till ${asStr(r.validTill)}` : ""}.` });
      });
    } catch (err) {
      throw new Error(`The portal made the e-way bill ${asStr(r.ewbNo)}, but SJMR could not save it: ${err instanceof Error ? err.message : "error"}. Do not make it again: press Generate once more and it is read back.`, { cause: err });
    }
    return { ok: true, message: r.duplicate ? `The portal already had this e-way bill (${asStr(r.ewbNo)}). It was read back and saved.` : `E-way bill ${asStr(r.ewbNo)} was made and saved with the invoice.`, ewayNo: asStr(r.ewbNo), ewayDate: day, validTill: asStr(r.validTill) };
  });

void einvoiceTable;
