/**
 * Fix 468: supplier e-invoices received through the company's e-invoicing provider (AZDAN). SJMR fetches the list and the e-invoice
 * XML on the main PC, keeps one row per provider transaction in `einvoice_inbox`, and fills a NEW purchase bill from it for the user
 * to check and save. Nothing is posted here: the bill is made by the normal purchase save. One bill per e-invoice: a bill of the same
 * supplier with the same supplier invoice number marks the e-invoice as billed, and no second draft is given.
 */
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { requireModule as requireStaffModule, writeAudit } from "@/lib/staff";
import { requireLicenceScreen } from "@/lib/module-flags";

/** Fix 764: Supplier e-invoices has its own licence box; every action asks it first. */
async function requireModule(...args: Parameters<typeof requireStaffModule>): ReturnType<typeof requireStaffModule> {
  requireLicenceScreen("supplierEinvoices", "Supplier e-invoices");
  return requireStaffModule(...args);
}
import { hasPerm } from "@/lib/permissions";
import { assertUaeBooks } from "@/lib/tax/uae-only";
import { isWafeqProvider } from "@/lib/einvoice-provider";
import { requireEinvoiceOn } from "@/lib/server/ae-einvoice";
import { draftFromInbound, parseInbound, tinOf, type InboundPurchaseAmounts } from "@/lib/einvoice-inbound";
import type { BillScanDraft } from "@/lib/bill-scan";

type HostFn = (action: string, data?: unknown) => Promise<unknown>;
function providerHost(): HostFn {
  const value = (globalThis as { __sjmrFnHost?: () => { einvoiceProvider?: HostFn } }).__sjmrFnHost?.();
  if (!value?.einvoiceProvider || typeof window !== "undefined") throw new Error("Supplier e-invoices need the current SJMR server on the main PC. Update and restart SJMR there.");
  return value.einvoiceProvider;
}

export const RECEIVE_OFF = "Receiving supplier e-invoices is switched off. Turn it on in Settings > E-invoicing.";
const MAX_PAGES = 6;

async function requireReceiveOn(sql: Sql): Promise<void> {
  await requireEinvoiceOn(sql);
  const row = (await sql.query<{ einvoice_receive: boolean | null }>("select einvoice_receive from settings where id = 'company'").catch(() => []))[0];
  if (row?.einvoice_receive !== true) throw new Error(RECEIVE_OFF);
}

export type InboxRow = {
  id: string;
  provider: string;
  environment: string;
  transactionId: string;
  receivedAt: string;
  senderPeppolId: string;
  senderName: string;
  kind: string;
  docNo: string;
  issueDate: string;
  currency: string;
  sellerTrn: string;
  net: number;
  vat: number;
  total: number;
  pdf: boolean;
  problem: string;
  status: "NEW" | "IGNORED" | "BILLED";
  supplierId: string;
  supplierName: string;
  purchaseId: string;
  purchaseNo: string;
};

type DbRow = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const n2 = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/** Suppliers keyed by the first 10 digits of their TRN (the Peppol TIN). Two suppliers with one TIN are not matched (ambiguous). */
async function suppliersByTin(sql: Sql): Promise<Map<string, { id: string; name: string } | null>> {
  const rows = await sql.query<{ id: string; name: string; trn: string | null }>("select id, name, trn from suppliers where coalesce(trn, '') <> ''");
  const map = new Map<string, { id: string; name: string } | null>();
  for (const r of rows) {
    const tin = tinOf(str(r.trn));
    if (tin.length !== 10) continue;
    map.set(tin, map.has(tin) ? null : { id: r.id, name: r.name });
  }
  return map;
}

/**
 * Fix 475: a bill already entered for this e-invoice when the seller's TRN matches no supplier (or matches two). The bill was
 * then made against a supplier picked by hand, so the supplier is unknown here: the same supplier invoice number, the same
 * date and the same total (to the fils) identify it. Only marks the inbox row as billed; bills typed by hand are never refused.
 */
export async function billByDocument(sql: Sql, number: string, issueDate: string, total: number): Promise<{ id: string; no: string } | null> {
  if (!number.trim() || !/^\d{4}-\d{2}-\d{2}/.test(issueDate) || !(total > 0)) return null;
  const rows = await sql.query<{ id: string; purchase_no: string }>(
    `select id, purchase_no from purchases
      where lower(trim(coalesce(supplier_inv_no, ''))) = lower(trim($1)) and purchase_date = $2::date
        and abs(coalesce(total_amount, 0) - $3) < 0.005 and coalesce(status, '') not in ('CANCELLED', 'VOID')
      order by created_at desc limit 1`,
    [number, issueDate.slice(0, 10), total],
  );
  return rows[0] ? { id: rows[0].id, no: rows[0].purchase_no } : null;
}

async function billsForRows(sql: Sql, rows: DbRow[], byTin: Map<string, { id: string; name: string } | null>) {
  const supplierIds: string[] = [];
  const supplierNums: string[] = [];
  const looseNums: string[] = [];
  const wanted: Array<{ supplierId: string; num: string; date: string; total: number; loose: boolean }> = [];
  for (const r of rows) {
    const supplier = byTin.get(tinOf(str(r.seller_trn)) || tinOf(str(r.sender_peppol_id).split(":")[1] || "")) || null;
    const num = str(r.doc_no).trim().toLowerCase();
    if (supplier && num) {
      supplierIds.push(supplier.id);
      supplierNums.push(num);
      wanted.push({ supplierId: supplier.id, num, date: "", total: 0, loose: false });
    } else if (str(r.doc_kind || "invoice") === "invoice") {
      const date = str(r.issue_date).slice(0, 10);
      const total = n2(r.total);
      if (num && /^\d{4}-\d{2}-\d{2}$/.test(date) && total > 0) {
        looseNums.push(num);
        wanted.push({ supplierId: "", num, date, total, loose: true });
      } else wanted.push({ supplierId: "", num: "", date: "", total: 0, loose: true });
    } else wanted.push({ supplierId: "", num: "", date: "", total: 0, loose: false });
  }
  const bySupplier = new Map<string, { id: string; no: string }>();
  if (supplierIds.length) {
    const found = await sql.query<{ id: string; purchase_no: string; supplier_id: string; num: string }>(
      `select id, purchase_no, supplier_id, lower(trim(coalesce(supplier_inv_no, ''))) as num
       from purchases
       where coalesce(status, '') not in ('CANCELLED', 'VOID')
         and supplier_id = any($1::text[])
         and lower(trim(coalesce(supplier_inv_no, ''))) = any($2::text[])
       order by created_at desc`,
      [[...new Set(supplierIds)], [...new Set(supplierNums)]],
    );
    for (const row of found) {
      const key = `${row.supplier_id}\n${row.num}`;
      if (!bySupplier.has(key)) bySupplier.set(key, { id: row.id, no: row.purchase_no });
    }
  }
  const loose: Array<{ id: string; no: string; num: string; date: string; total: number }> = [];
  if (looseNums.length) {
    const found = await sql.query<{ id: string; purchase_no: string; num: string; d: string; total_amount: number }>(
      `select id, purchase_no, lower(trim(coalesce(supplier_inv_no, ''))) as num, purchase_date::text as d, total_amount
       from purchases
       where coalesce(status, '') not in ('CANCELLED', 'VOID')
         and lower(trim(coalesce(supplier_inv_no, ''))) = any($1::text[])
       order by created_at desc`,
      [[...new Set(looseNums)]],
    );
    for (const row of found) loose.push({ id: row.id, no: row.purchase_no, num: row.num, date: String(row.d || "").slice(0, 10), total: n2(row.total_amount) });
  }
  return wanted.map((want) => {
    if (!want.loose && want.supplierId) return bySupplier.get(`${want.supplierId}\n${want.num}`) || null;
    if (!want.loose || !want.num) return null;
    const hit = loose.find((row) => row.num === want.num && row.date === want.date && Math.abs(row.total - want.total) < 0.005);
    return hit ? { id: hit.id, no: hit.no } : null;
  });
}

async function shape(sql: Sql, rows: DbRow[]): Promise<InboxRow[]> {
  const byTin = await suppliersByTin(sql);
  const bills = await billsForRows(sql, rows, byTin);
  const out: InboxRow[] = [];
  rows.forEach((r, index) => {
    const supplier = byTin.get(tinOf(str(r.seller_trn)) || tinOf(str(r.sender_peppol_id).split(":")[1] || "")) || null;
    const bill = bills[index] || null;
    const stored = str(r.status);
    out.push({
      id: str(r.id),
      provider: str(r.provider),
      environment: str(r.environment),
      transactionId: str(r.transaction_id),
      receivedAt: str(r.received_at),
      senderPeppolId: str(r.sender_peppol_id),
      senderName: str(r.sender_name),
      kind: str(r.doc_kind) || "invoice",
      docNo: str(r.doc_no),
      issueDate: str(r.issue_date),
      currency: str(r.currency),
      sellerTrn: str(r.seller_trn),
      net: n2(r.net_amount),
      vat: n2(r.vat_amount),
      total: n2(r.total),
      pdf: r.pdf_available === true,
      problem: str(r.problem),
      status: bill ? "BILLED" : stored === "IGNORED" ? "IGNORED" : "NEW",
      supplierId: supplier?.id || "",
      supplierName: supplier?.name || "",
      purchaseId: bill?.id || "",
      purchaseNo: bill?.no || "",
    });
  });
  return out;
}

export type InboxList = { on: boolean; fetchByDocumentId: boolean; rows: InboxRow[]; since: string; canFetch: boolean };

export const listInbox = createServerFn({ method: "GET", name: "einvoice-inbox.listInbox" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<InboxList> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "purchases", "view");
    assertUaeBooks("Supplier e-invoices");
    const set = (await sql.query<{ einvoice_receive: boolean | null; einvoice_inbox_since: string | null; einvoice_receive_provider: string | null }>("select einvoice_receive, einvoice_inbox_since, einvoice_receive_provider from settings where id = 'company'").catch(() => []))[0];
    const exists = (await sql.query<{ t: string | null }>("select to_regclass('einvoice_inbox')::text as t"))[0]?.t;
    const rows = exists
      ? await sql.query<DbRow>("select id, provider, environment, transaction_id, received_at, sender_peppol_id, sender_name, doc_kind, doc_no, issue_date, currency, seller_trn, net_amount, vat_amount, total, pdf_available, problem, status from einvoice_inbox order by received_at desc nulls last, fetched_at desc limit 500")
      : [];
    return { on: set?.einvoice_receive === true, fetchByDocumentId: isWafeqProvider(str(set?.einvoice_receive_provider)), rows: await shape(sql, rows), since: str(set?.einvoice_inbox_since), canFetch: hasPerm(staff.permissions as never, "purchases", "add", staff.role as never) };
  });

export type FetchResult = { ok: boolean; added: number; skipped: number; problems: number; message: string };

type ReceiveNotification = { taxpayerId: string; buyerPeppolId: string; grantIds: string[] };

async function receiveWafeqDocument(
  sql: Sql, host: HostFn, selected: string, documentId: string, receivedAt: string, staff: Awaited<ReturnType<typeof requireModule>> | null,
  notification?: ReceiveNotification,
): Promise<FetchResult> {
  const live = selected === "wafeq_live";
  if (!/^inv_[A-Za-z0-9_-]{1,120}$/.test(documentId)) throw new Error("Enter the document ID from the received document event.");
  const id = `wafeq:${live ? "live" : "sandbox"}:${documentId}`;
  const seen = await sql.query<{ id: string }>("select id from einvoice_inbox where id = $1", [id]);
  if (seen.length) return { ok: true, added: 0, skipped: 1, problems: 0, message: "This document is already in the inbox." };
  const file = await host("file", { provider: selected, transactionId: documentId, file: "invoice-xml", notification }) as {
    ok: boolean; text?: string; receiverPeppolId?: string; error?: string;
  };
  if (!file.ok || !file.text) throw new Error(file.error || "The document XML could not be downloaded.");
  const doc = parseInbound(file.text);
  if (!file.receiverPeppolId || doc.buyerPeppolId !== file.receiverPeppolId) throw new Error("The document buyer does not match this company’s configured buyer Peppol ID.");
  if ((doc.kind !== "invoice" && doc.kind !== "credit-note") || !doc.number || !doc.issueDate) throw new Error("The XML must contain a supplier invoice or credit note number and issue date.");
  const credit = doc.kind === "credit-note";
  return withTx(sql, async () => {
    const inserted = await sql.query<{ id: string }>(
      `insert into einvoice_inbox (id, provider, environment, transaction_id, received_at, sender_peppol_id, sender_name, doc_kind, doc_no,
         issue_date, currency, seller_trn, net_amount, vat_amount, total, xml, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'NEW') on conflict (id) do nothing returning id`,
      [id, selected, live ? "production" : "test", documentId, receivedAt, doc.sellerPeppolId, doc.sellerName, doc.kind, doc.number, doc.issueDate, doc.currency, doc.sellerTrn, doc.net, doc.vat, doc.payable, file.text],
    );
    if (!inserted.length) return { ok: true, added: 0, skipped: 1, problems: 0, message: "This document is already in the inbox." };
    await writeAudit(sql, staff, { action: "EINVOICE_INBOX_FETCHED", entityType: "EInvoiceInbox", entityId: id, notes: `${staff ? "Received" : "Automatically received"} a supplier ${credit ? "credit note" : "invoice"} in ${live ? "Live" : "Sandbox"}.` });
    return { ok: true, added: 1, skipped: 0, problems: 0, message: credit ? "Supplier credit note received. It is not a purchase bill. Record it as a debit note against the bill." : "Supplier invoice received. Review it before creating a purchase bill." };
  });
}

/** Invoked only by the verified main-PC webhook worker, never exported as a window action. */
export const fetchWafeqNotification = createServerFn({ method: "POST", name: "einvoice-inbox.fetchWafeqNotification" })
  .validator((data: { provider: string; documentId: string; receivedAt: string; notification: ReceiveNotification }) => data)
  .handler(async ({ data }): Promise<FetchResult> => {
    const hostContext = (globalThis as { __sjmrFnHost?: () => { wafeqInboundJob?: boolean } }).__sjmrFnHost?.();
    if (hostContext?.wafeqInboundJob !== true || !isWafeqProvider(data.provider)) throw new Error("This action belongs to the supplier e-invoice receiver.");
    const sql = await appSql();
    assertUaeBooks("Supplier e-invoices");
    await requireReceiveOn(sql);
    const settings = (await sql.query<{ einvoice_receive_provider: string | null }>("select einvoice_receive_provider from settings where id = 'company'"))[0];
    if (settings?.einvoice_receive_provider !== data.provider) throw new Error("The purchase e-invoice provider changed.");
    return receiveWafeqDocument(sql, providerHost(), data.provider, data.documentId, data.receivedAt, null, data.notification);
  });

/** Asks the provider for new supplier e-invoices and keeps them. Safe to repeat: a transaction already kept is never added twice. */
export const fetchInbox = createServerFn({ method: "POST", name: "einvoice-inbox.fetchInbox" })
  .middleware([authMiddleware])
  .validator((d: { full?: boolean; documentId?: string } | undefined) => d || {})
  .handler(async ({ data, context }): Promise<FetchResult> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "purchases", "add");
    assertUaeBooks("Supplier e-invoices");
    await requireReceiveOn(sql);
    const host = providerHost();
    const company = (await sql.query<{ vat_trn: string | null; einvoice_inbox_since: string | null; einvoice_receive_provider: string | null }>("select vat_trn, einvoice_inbox_since, einvoice_receive_provider from settings where id = 'company'"))[0];
    const tin = tinOf(str(company?.vat_trn));
    const receiverPeppolId = tin.length === 10 ? `0235:${tin}` : "";
    const selected = str(company?.einvoice_receive_provider);
    if (isWafeqProvider(selected)) {
      return receiveWafeqDocument(sql, host, selected, str(data.documentId).trim(), new Date().toISOString(), staff);
    }
    if (data.documentId) throw new Error("Select a purchase connection that receives by document ID in e-invoicing settings first.");
    const last = selected && !data.full ? (await sql.query<{ stamp: string }>("select max(received_at)::text as stamp from einvoice_inbox where provider = $1", [selected]))[0]?.stamp : company?.einvoice_inbox_since;
    const since = data.full ? "" : str(last);
    let cursor = "";
    let added = 0;
    let skipped = 0;
    let problems = 0;
    let newest = since;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = (await host("inboxList", { receiverPeppolId, since, cursor, provider: selected })) as {
        ok: boolean;
        error?: string;
        environment?: string;
        provider?: string;
        nextCursor?: string;
        items?: Array<{ transactionId: string; status: string; senderPeppolId: string; senderName: string; createdAt: string; xml: boolean; sbd: boolean; pdf: boolean }>;
      };
      if (!r.ok) {
        if (added || skipped) break;
        throw new Error(r.error || "The provider did not answer.");
      }
      const status = r.provider ? r : (await host("status")) as { provider?: string };
      const provider = str(status.provider) || "azdan";
      for (const item of r.items || []) {
        const id = `${provider}:${item.transactionId}`;
        if (item.createdAt && (!newest || item.createdAt > newest)) newest = item.createdAt;
        const seen = await sql.query<{ id: string }>("select id from einvoice_inbox where id = $1", [id]);
        if (seen.length) {
          skipped += 1;
          continue;
        }
        let xml = "";
        let problem = "";
        for (const file of item.xml || !item.sbd ? ["invoice-xml", "sbd-xml"] : ["sbd-xml"]) {
          const f = (await host("file", { transactionId: item.transactionId, file, provider })) as { ok: boolean; text?: string; error?: string; missing?: boolean };
          if (f.ok && f.text) {
            xml = f.text;
            break;
          }
          problem = str(f.error);
          if (!f.missing) break;
        }
        let doc: ReturnType<typeof parseInbound> | null = null;
        if (xml) {
          try {
            doc = parseInbound(xml);
            problem = "";
          } catch (err) {
            problem = err instanceof Error ? err.message : "The e-invoice could not be read.";
          }
        }
        if (problem) problems += 1;
        await sql.query(
          `insert into einvoice_inbox (id, provider, environment, transaction_id, received_at, sender_peppol_id, sender_name, doc_kind, doc_no, issue_date, currency, seller_trn, net_amount, vat_amount, total, xml, pdf_available, problem, status)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'NEW') on conflict (id) do nothing`,
          [
            id, provider, str(r.environment), item.transactionId, item.createdAt || null, item.senderPeppolId, item.senderName || doc?.sellerName || "",
            doc?.kind || null, doc?.number || null, doc?.issueDate || null, doc?.currency || null, doc?.sellerTrn || null,
            doc ? doc.net : null, doc ? doc.vat : null, doc ? doc.total : null, xml ? xml.slice(0, 5_000_000) : null, item.pdf === true, problem || null,
          ],
        );
        added += 1;
      }
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    if (!selected && newest && newest !== since) await sql.query("update settings set einvoice_inbox_since = $1 where id = 'company'", [newest]);
    if (added) {
      await writeAudit(sql, staff, { action: "EINVOICE_INBOX_FETCHED", entityType: "EInvoiceInbox", entityId: "inbox", notes: `${added} supplier e-invoice(s) received, ${problems} could not be read.` });
    }
    const message = added
      ? `${added} new supplier e-invoice${added === 1 ? "" : "s"}${problems ? `, ${problems} could not be read (see the list)` : ""}.`
      : "No new supplier e-invoices.";
    return { ok: true, added, skipped, problems, message };
  });

export type InboxDraft = { draft: BillScanDraft; amounts: InboundPurchaseAmounts; supplierId: string; supplierName: string; trn: string; currency: string; note: string };

/** The purchase bill draft of one received e-invoice. Refused for a credit note, an unreadable file, or one already billed. */
export const inboxDraft = createServerFn({ method: "GET", name: "einvoice-inbox.inboxDraft" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }): Promise<InboxDraft> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "add");
    assertUaeBooks("Supplier e-invoices");
    await requireReceiveOn(sql);
    const row = (await sql.query<DbRow>("select * from einvoice_inbox where id = $1", [String(data.id || "")]))[0];
    if (!row) throw new Error("This supplier e-invoice is not in the list any more.");
    if (!str(row.xml)) throw new Error(str(row.problem) || "The e-invoice file was not received. Fetch again later.");
    const doc = parseInbound(str(row.xml));
    if (doc.currency && doc.currency !== "AED") throw new Error(`This e-invoice is in ${doc.currency}. Enter the bill by hand in the company currency.`);
    const [shaped] = await shape(sql, [row]);
    if (shaped.purchaseId) throw new Error(`A purchase bill (${shaped.purchaseNo}) already exists for this e-invoice. It is not made twice.`);
    const draft = draftFromInbound(doc);
    const amounts = { net: doc.net, vat: doc.vat, rounding: doc.rounding, payable: doc.payable };
    const extra: string[] = [];
    if (doc.allowance) extra.push(`a document discount of ${doc.allowance.toFixed(2)}`);
    if (doc.charge) extra.push(`a document charge of ${doc.charge.toFixed(2)}`);

    const note = extra.length ? `The e-invoice has ${extra.join(", ")}: enter it on the bill so the total matches.` : "";
    return { draft, amounts, supplierId: shaped.supplierId, supplierName: shaped.supplierName || doc.sellerName, trn: doc.sellerTrn, currency: doc.currency, note };
  });

/** Hides or shows again a received e-invoice in the list (no data is deleted). */
export const setInboxStatus = createServerFn({ method: "POST", name: "einvoice-inbox.setInboxStatus" })
  .middleware([authMiddleware])
  .validator((d: { id: string; status: "NEW" | "IGNORED" }) => d)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "purchases", "add");
    assertUaeBooks("Supplier e-invoices");
    const status = data.status === "IGNORED" ? "IGNORED" : "NEW";
    await withTx(sql, async () => {
      const r = await sql.query<{ id: string }>("update einvoice_inbox set status = $1, updated_at = now() where id = $2 returning id", [status, String(data.id || "")]);
      if (!r.length) throw new Error("This supplier e-invoice is not in the list any more.");
      await writeAudit(sql, staff, { action: status === "IGNORED" ? "EINVOICE_INBOX_IGNORED" : "EINVOICE_INBOX_RESTORED", entityType: "EInvoiceInbox", entityId: String(data.id) });
    });
    return { ok: true };
  });

/** The supplier's PDF of a received e-invoice (fetched from the provider on demand, English or Arabic). */
export const inboxPdf = createServerFn({ method: "GET", name: "einvoice-inbox.inboxPdf" })
  .middleware([authMiddleware])
  .validator((d: { id: string; lang?: "en" | "ar" }) => d)
  .handler(async ({ data, context }): Promise<{ ok: boolean; base64?: string; error?: string }> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    assertUaeBooks("Supplier e-invoices");
    await requireReceiveOn(sql);
    const row = (await sql.query<{ transaction_id: string; provider: string }>("select transaction_id, provider from einvoice_inbox where id = $1", [String(data.id || "")]))[0];
    if (!row) return { ok: false, error: "This supplier e-invoice is not in the list any more." };
    const r = (await providerHost()("file", { transactionId: row.transaction_id, provider: row.provider, file: "invoice-pdf", lang: data.lang === "ar" ? "ar" : "en" })) as { ok: boolean; base64?: string; error?: string };
    return r.ok ? { ok: true, base64: r.base64 } : { ok: false, error: r.error || "No PDF." };
  });
