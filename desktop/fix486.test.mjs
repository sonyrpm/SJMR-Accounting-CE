// Fix 486: a send whose answer is lost (timeout, crash, closed
// window) stays recoverable. The exact request (number, XML, Idempotency-Key, UUID) is saved with the "sending" claim BEFORE the POST,
// Check submission status is offered while sending and finds the send by that ORIGINAL key (never by the invoice number), a confirmed
// 404 lets Send reuse the same XML and key, an unsure answer blocks Send, and a refused send can be corrected and sent.
// Real books server, real bundle, a fake AZDAN behind the host hook the program uses.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import net from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { startWafeqWebhook } from "./wafeq-inbound-webhook.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense, startWafeqSupplierReceipt, writeCompanyRegistry } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted, ip = "127.0.0.1", method = "POST") {
  if (headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && body && body.userId && ip === "127.0.0.1") {
    headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix486-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix486-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ inventory: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}





// ---------------------------------------------------------------- a fake AZDAN behind the same host hook the program uses
const keyOf = (xml) => `sjmr-${/<cbc:UUID>\s*([^<\s]+)\s*</.exec(xml)?.[1] || "doc"}-${crypto.createHash("sha256").update(xml).digest("hex").slice(0, 12)}`.slice(0, 120);
function fakeAzdan() {
  const log = { submits: [], finds: [], statusReads: [] };
  const fake = {
    log,
    submit: async () => ({ ok: true, entryId: "txn_1", entryStatus: "SUBMITTED", submitted: true, transmissionId: "msg-1@ap" }),
    find: async () => ({ ok: false, notFound: true }),
    status: async (entryId) => ({ ok: true, entryId, status: "SUBMITTED", taxStatus: "" }),
  };
  const host = async (op, data) => {
    if (op === "status") return { ready: true, provider: "azdan", providerLabel: "AZDAN", environment: fake.environment || "LIVE", providerCompanyId: "", keySaved: true, keyHint: "abcd", mainWindow: true };
    if (op === "prepareSubmission") return { key: keyOf(String(data.xml)), provider: "azdan", environment: "LIVE" };
    if (op === "submit") { log.submits.push({ ...data }); return fake.submit(data); }
    if (op === "findEntry") { log.finds.push({ ...data }); return fake.find(data); }
    if (op === "entryStatus") { log.statusReads.push(data.entryId); return fake.status(data.entryId); }
    throw new Error("unexpected " + op);
  };
  return { fake, host };
}
async function withHost(host, fn) {
  const before = globalThis.__sjmrFnHost;
  globalThis.__sjmrFnHost = () => ({ ...before?.(), einvoiceProvider: host });
  try { return await fn(); } finally { globalThis.__sjmrFnHost = before; }
}
async function seedUae() {
  await booksQuery(`update settings set einvoice_enabled = true, einvoice_free_plan = false, einvoice_auto_lock = true, company_name = 'Al Noor Trading',
    legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai',
    trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism' where id = 'company'`);
  await booksQuery(`insert into customers (id, customer_code, name, trn, address, city) values ('c1','C-1','Gulf Pumps LLC','134567890123003','Street 4, Abu Dhabi','Abu Dhabi')`);
  await booksQuery(`insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, discount, vat_amount, total_amount, balance, status, vat_kind, payment_method)
    values ('inv1','FZ-INV/2026/0050','2026-11-20','c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT')`);
  await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','SRV-1','Pump service',100,'NOS',false,'84137000')`);
  await booksQuery(`insert into invoice_items (id, invoice_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order) values ('ii1','inv1','it1','Pump service',1,100,100,5,0)`);
}
const send = () => run("ae-einvoice.sendToProvider", { kind: "invoice", id: "inv1" });
const check = () => run("ae-einvoice.refreshProviderStatus", { kind: "invoice", id: "inv1" });
const row = async () => (await booksQuery("select einvoice_status, einvoice_entry_id, einvoice_uuid, einvoice_request_no, einvoice_request_xml, einvoice_request_key, einvoice_request_uuid from invoices where id = 'inv1'"))[0];
const invoiceCount = async () => (await booksQuery("select count(*)::int as n from invoices"))[0].n;
const lost = async () => { throw new Error("socket hang up"); };

test("the e-invoice file of the seeded invoice is ready (so the send tests below really send)", async () => {
  await withBooks(async () => {
    await seedUae();
    const f = await run("ae-einvoice.einvoiceFile", { kind: "invoice", id: "inv1" }, "user-admin", "GET");
    assert.equal(f.json.ok, true, JSON.stringify(f.json));
    assert.deepEqual(f.json.value.problems, []);
  });
});

test("the exact request (number, XML, key, UUID) is saved BEFORE the POST, and the UUID is kept after", async () => {
  await withBooks(async () => {
    await seedUae();
    const { fake, host } = fakeAzdan();
    let atSend = null;
    fake.submit = async () => {
      atSend = await row(); // what the books hold at the moment of transmission
      return { ok: true, entryId: "txn_1", entryStatus: "SUBMITTED", submitted: true };
    };
    await withHost(host, async () => {
      const r = await send();
      assert.equal(r.json.value?.ok, true, JSON.stringify(r.json));
    });
    const sent = fake.log.submits[0];
    assert.equal(atSend.einvoice_status, "SJMR_SENDING");
    assert.equal(atSend.einvoice_request_no, "FZ-INV/2026/0050");
    assert.equal(atSend.einvoice_request_xml, sent.xml, "the XML sent is the XML saved");
    assert.equal(atSend.einvoice_request_key, sent.key, "the key sent is the key saved");
    assert.equal(sent.key, keyOf(sent.xml));
    assert.ok(atSend.einvoice_request_uuid);
    assert.ok(!/azd_|Bearer/i.test(JSON.stringify(atSend)), "no API credential in the books");
    const after = await row();
    assert.equal(after.einvoice_entry_id, "txn_1");
    assert.equal(after.einvoice_uuid, atSend.einvoice_request_uuid);
  });
});

test("a lost answer stays 'sending': Send is blocked, Check finds it by the ORIGINAL key (never the number), one invoice, one submission", async () => {
  await withBooks(async () => {
    await seedUae();
    const { fake, host } = fakeAzdan();
    fake.submit = lost;
    await withHost(host, async () => {
      const r = await send();
      assert.equal(r.json.ok, false, "the lost answer is reported");
      assert.equal((await row()).einvoice_status, "SJMR_SENDING", "an unsure outcome is not marked failed");
      const again = await send();
      assert.equal(again.json.ok, false);
      assert.match(JSON.stringify(again.json), /Check submission status/);
      assert.equal(fake.log.submits.length, 1, "no second POST while the outcome is unknown");
      const key = (await row()).einvoice_request_key;
      fake.find = async () => ({ ok: true, entryId: "txn_lost", status: "SUBMITTED", taxStatus: "" });
      const c = await check();
      assert.equal(c.json.value?.ok, true, JSON.stringify(c.json));
      const asked = fake.log.finds[0];
      assert.equal(asked.key, key, "asked by the key saved before the send");
      assert.equal(asked.documentId, "", "AZDAN is never asked by the invoice number");
      assert.equal(asked.xml, (await row()).einvoice_request_xml, "the saved XML, not a rebuilt one");
    });
    assert.deepEqual((await row()).einvoice_entry_id, "txn_lost");
    assert.equal(await invoiceCount(), 1);
  });
});

test("a confirmed 404 for the key lets Send reuse the SAME XML and key", async () => {
  await withBooks(async () => {
    await seedUae();
    const { fake, host } = fakeAzdan();
    fake.submit = lost;
    await withHost(host, async () => {
      await send();
      const saved = await row();
      fake.find = async () => ({ ok: false, notFound: true });
      const c = await check();
      assert.equal(c.json.value?.ok, false);
      assert.match(c.json.value.error, /same XML and key/);
      assert.equal((await row()).einvoice_status, "SJMR_NOT_FOUND");
      fake.submit = async () => ({ ok: true, entryId: "txn_2", entryStatus: "SUBMITTED", submitted: true });
      const r = await send();
      assert.equal(r.json.value?.ok, true, JSON.stringify(r.json));
      assert.equal(fake.log.submits.length, 2);
      assert.equal(fake.log.submits[1].key, saved.einvoice_request_key, "the retry carries the original key");
      assert.equal(fake.log.submits[1].xml, saved.einvoice_request_xml, "and the original XML");
    });
    assert.equal((await row()).einvoice_entry_id, "txn_2");
  });
});

test("an unavailable lookup is not 'nothing recorded': the send stays unresolved and blocked", async () => {
  await withBooks(async () => {
    await seedUae();
    const { fake, host } = fakeAzdan();
    fake.submit = lost;
    await withHost(host, async () => {
      await send();
      fake.find = async () => ({ ok: false, error: "AZDAN could not confirm this submission." });
      const c = await check();
      assert.equal(c.json.value?.ok, false);
      assert.match(c.json.value.error, /could not confirm/);
      assert.equal((await row()).einvoice_status, "SJMR_SENDING");
      assert.equal((await send()).json.ok, false);
      assert.equal(fake.log.submits.length, 1);
    });
  });
});

test("Fix 486 review: a send AZDAN refused can be corrected and sent again (no permanent block)", async () => {
  await withBooks(async () => {
    await seedUae();
    const { fake, host } = fakeAzdan();
    fake.submit = async () => ({ ok: false, refused: true, definitive: true, error: "AZDAN did not accept the document.", reasons: ["BR-AE-01"] });
    await withHost(host, async () => {
      const r = await send();
      assert.equal(r.json.value?.ok, false);
      assert.equal((await row()).einvoice_status, "SJMR_FAILED", "a refusal is final: nothing recorded at AZDAN");
      const first = (await row()).einvoice_request_key;
      await booksQuery("update invoices set po_no = 'PO-77' where id = 'inv1'"); // the user corrects the document
      fake.submit = async () => ({ ok: true, entryId: "txn_3", entryStatus: "SUBMITTED", submitted: true });
      const again = await send();
      assert.equal(again.json.value?.ok, true, JSON.stringify(again.json));
      assert.notEqual(fake.log.submits[1].key, first, "a corrected file gets its own key");
      assert.equal((await row()).einvoice_request_key, fake.log.submits[1].key);
    });
  });
});

test("AZDAN test XML uses the assigned seller endpoint and preserves the VAT TRN", async () => {
  await withBooks(async root => {
    await seedUae();
    await booksQuery("update settings set vat_trn='100111220000003' where id='company'");
    await booksQuery("update customers set trn='100111374700003' where id='c1'");
    await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason) values ('cn1','CN-001','2026-11-21','c1','inv1',105,5,'Return')");
    await booksQuery("insert into credit_note_items (id, credit_note_id, item_id, description, quantity, unit_price, amount, vat_amount) values ('ci1','cn1','it1','Pump service',1,100,100,5)");
    const { createEInvoiceProvider } = await import("./einvoice-provider.mjs");
    const requests = [];
    const api = createEInvoiceProvider({
      root: () => root, companyId: () => "test-company",
      fetchImpl: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body), key: options.headers["Idempotency-Key"] });
        return url.endsWith("/validate")
          ? Response.json({ valid: true })
          : Response.json({ transactionId: "txn_" + requests.length, status: "queued" }, { status: 202 });
      },
    });
    const main = { mainWindow: true };
    const testSender = "0235:1001112107";
    api.configure({ provider: "azdan_dev", senderPeppolId: testSender, apiKey: "fixture-development-azdan" }, main);
    const host = (op, data) => {
      if (op === "status") return api.status();
      if (op === "prepareSubmission") return api.prepareSubmission(data.xml);
      if (op === "submit") return api.submitXml(data.xml, data);
      throw new Error(op);
    };
    await withHost(host, async () => {
      const invoice = { kind: "invoice", id: "inv1" };
      const normal = await run("ae-einvoice.einvoiceFile", invoice, "user-admin", "GET");
      assert.match(normal.json.value.xml, /<cbc:EndpointID schemeID="0235">1001112200<\/cbc:EndpointID>/);

      for (const doc of [invoice, { kind: "credit-note", id: "cn1" }]) {
        const validated = await run("ae-einvoice.checkWithProvider", doc);
        assert.equal(validated.json.value?.ok, true, JSON.stringify(validated.json));
        const validation = requests.at(-1);
        assert.equal(validation.url, "https://peppol-dev.azdanapps.com/api/v1/integrations/peppol/validate");
        assert.equal(validation.body.environment, "test");
        assert.equal(validation.body.senderPeppolId, testSender);
        assert.equal(validation.body.receiverPeppolId, "0235:1001113747");
        assert.match(validation.body.xml, /<cbc:EndpointID schemeID="0235">1001112107<\/cbc:EndpointID>/);
        assert.match(validation.body.xml, /<cbc:CompanyID>100111220000003<\/cbc:CompanyID>/);
        assert.equal(validation.key, undefined);
        const sent = await run("ae-einvoice.sendToProvider", doc);
        assert.equal(sent.json.value?.ok, true, JSON.stringify(sent.json));
        const submission = requests.at(-1);
        assert.equal(submission.url, "https://peppol-dev.azdanapps.com/api/v1/integrations/peppol/invoices");
        assert.deepEqual(submission.body, validation.body);
        assert.ok(submission.key);
        const table = doc.kind === "invoice" ? "invoices" : "credit_notes";
        const [saved] = await booksQuery(`select einvoice_request_xml, einvoice_request_key from ${table} where id = $1`, [doc.id]);
        assert.equal(saved.einvoice_request_xml, submission.body.xml);
        assert.equal(saved.einvoice_request_key, submission.key);
      }

      api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, senderPeppolId: testSender, apiKey: "fixture-production-azdan" }, main);
      const before = requests.length;
      const refused = await run("ae-einvoice.checkWithProvider", invoice);
      assert.equal(refused.json.value?.ok, false, JSON.stringify(refused.json));
      assert.match(refused.json.value.error, /1001112107.*1001112200/);
      assert.equal(requests.length, before, "the mismatched sender never reached production");
    });
  });
});

test("Fix 628: a status of the other mode is never saved or locked; only a user with the send permission locks", async () => {
  await withBooks(async () => {
    await seedUae();
    await booksQuery(
      `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-reader','user-reader','reader','Reader','ACCOUNTANT',$1,true,'plain$x')`,
      [JSON.stringify({ invoices: { view: true, add: true, edit: true }, einvoiceSend: { view: false } })],
    );
    const { fake, host } = fakeAzdan();
    const locked = async () => Boolean((await booksQuery("select einvoice_sent_at from invoices where id = 'inv1'"))[0].einvoice_sent_at);
    await withHost(host, async () => {
      const sent = await send();
      assert.equal(sent.json.value?.ok, true, JSON.stringify(sent.json));
      // AZDAN reports a TEST transaction for a Live send: nothing is saved or locked
      fake.status = async (entryId) => ({ ok: true, entryId, status: "DELIVERED", taxStatus: "SENT", environment: "test" });
      const wrong = await check();
      assert.equal(wrong.json.value?.ok, false);
      assert.match(wrong.json.value.error, /test transaction/);
      assert.equal((await row()).einvoice_status, "SUBMITTED", "the status of the other mode is not saved");
      assert.equal(await locked(), false);
      // the right mode, read by a user WITHOUT the send permission: Fix 906: a real e-invoice is locked whoever reads it
      fake.status = async (entryId) => ({ ok: true, entryId, status: "DELIVERED", taxStatus: "SENT", environment: "production" });
      const reader = await run("ae-einvoice.refreshProviderStatus", { kind: "invoice", id: "inv1" }, "user-reader");
      assert.equal(reader.json.value?.ok, true, JSON.stringify(reader.json));
      assert.match(reader.json.value.message, /now locked/);
      assert.equal((await row()).einvoice_status, "DELIVERED");
      assert.equal(await locked(), true);
      // a Sandbox one still needs a user who may send
      await booksQuery("update invoices set einvoice_env = 'SANDBOX', einvoice_sent_at = null where id = 'inv1'");
      fake.environment = "SANDBOX";
      fake.status = async (entryId) => ({ ok: true, entryId, status: "DELIVERED", taxStatus: "SENT", environment: "test" });
      const again = await run("ae-einvoice.refreshProviderStatus", { kind: "invoice", id: "inv1" }, "user-reader");
      assert.match(again.json.value?.message || "", /not locked yet/, JSON.stringify(again.json));
      assert.equal(await locked(), false);
      const admin = await check();
      assert.match(admin.json.value?.message || "", /now locked/);
      assert.equal(await locked(), true);
    });
  });
});

test("Wafeq checks and sends the posted invoice as JSON and locks once reporting is confirmed", async () => {
  await withBooks(async root => {
    await seedUae();
    await booksQuery("update customers set party_details = $1 where id = 'c1'", [JSON.stringify({tin: "1999200000"})]);
    const { createEInvoiceProvider } = await import("./einvoice-provider.mjs");
    const requests = [];
    let reportStatus = "reporting";
    const api = createEInvoiceProvider({ root: () => root, companyId: () => "test-company",
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        assert.equal(options.headers["x-ae-grant-id"], "test-grant");
        const body = url.endsWith("/validate") ? { valid: true } : options.method === "POST"
          ? { document_id: "inv_test", status: "reporting_only" } : { delivery_status: "not_applicable", tdd_status: reportStatus };
        return Response.json(body);
      } });
    api.configure({ provider: "wafeq", taxpayerId: "test-taxpayer", grantId: "test-grant", apiKey: "pk_test_fixture" }, { mainWindow: true });
    const host = (op, data) => {
      if (op === "status") return api.status();
      if (op === "prepareSubmission") return api.prepareSubmission(data.xml);
      if (op === "submit") return api.submitXml(data.xml, data);
      if (op === "entryStatus") return api.entryStatus(data.entryId, data.kind);
      throw new Error(op);
    };
    await withHost(host, async () => {
      const validated = await run("ae-einvoice.checkWithProvider", { kind: "invoice", id: "inv1" });
      assert.equal(validated.json.value?.ok, true, JSON.stringify(validated.json));
      const sent = await send();
      assert.equal(sent.json.value?.ok, true, JSON.stringify(sent.json));
      const saved = await row();
      assert.equal(saved.einvoice_request_xml, requests[2].options.body);
      assert.equal(saved.einvoice_request_key, requests[2].options.headers["Idempotency-Key"]);
      assert.equal(JSON.parse(saved.einvoice_request_xml).line_items[0].unit_price, 100);
      assert.equal(requests[1].options.body, requests[2].options.body);
      const listRow = async () => {
        const list = await run("sales.listInvoices", {}, "user-admin", "GET");
        assert.equal(list.json.ok, true, JSON.stringify(list.json));
        return list.json.value.find(invoice => invoice.id === "inv1");
      };
      assert.deepEqual((await listRow()).einvoice, {
        provider: "wafeq", status: "REPORTING_ONLY", taxStatus: "", accepted: true, locked: false,
      });
      const pending = await check();
      assert.equal(pending.json.value?.state?.taxStatus, "REPORTING");
      assert.equal((await listRow()).einvoice.locked, false);
      reportStatus = "reported";
      await booksQuery("update settings set einvoice_auto_lock = false where id = 'company'");
      assert.equal((await check()).json.value?.ok, true);
      assert.equal((await listRow()).einvoice.locked, false, "automatic lock remains optional");
      await booksQuery("update settings set einvoice_auto_lock = true where id = 'company'");
      const confirmed = await check();
      assert.equal(confirmed.json.value?.state?.taxStatus, "REPORTED", JSON.stringify(confirmed.json));
      assert.match(confirmed.json.value.message, /now locked/);
      assert.deepEqual((await listRow()).einvoice, {
        provider: "wafeq", status: "NOT_APPLICABLE", taxStatus: "REPORTED", accepted: true, locked: true,
      });
      assert.equal((await row()).einvoice_uuid, saved.einvoice_request_uuid);
      assert.ok(requests.slice(3).every(request => request.url === "https://api.wafeq.com/ae/v1/invoices/inv_test"));
      assert.equal(JSON.parse(saved.einvoice_request_xml).customer.id, "0235:1999200000");
      await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason) values ('cn1','CN-001','2026-11-21','c1','inv1',105,5,'Return')");
      await booksQuery("insert into credit_note_items (id, credit_note_id, item_id, description, quantity, unit_price, amount, vat_amount) values ('ci1','cn1','it1','Pump service',1,100,100,5)");
      const credit = await run("ae-einvoice.sendToProvider", { kind: "credit-note", id: "cn1" });
      assert.equal(credit.json.value?.ok, true, JSON.stringify(credit.json));
      assert.equal(requests.at(-1).url, "https://api.wafeq.com/ae/v1/credit-notes");
      assert.equal(JSON.parse(requests.at(-1).options.body).previous_document_id, "inv_test");
    });
  });
});

test("a Sandbox supplier invoice is downloaded as the buyer and stored once for purchase review", async () => {
  await withBooks(async root => {
    await seedUae();
    await booksQuery("update settings set einvoice_receive = true, einvoice_receive_provider = 'wafeq' where id = 'company'");
    await booksQuery("update staff_users set permissions = $1 where user_id = 'user-limited'", [JSON.stringify({ purchases: { view: true, add: false } })]);
    const invoice = await run("ae-einvoice.einvoiceFile", { kind: "invoice", id: "inv1" }, "user-admin", "GET");
    assert.equal(invoice.json.ok, true, JSON.stringify(invoice.json));
    const xml = invoice.json.value.xml;
    assert.ok(xml);
    const creditXml = xml.replaceAll("InvoicedQuantity", "CreditedQuantity").replaceAll("InvoiceLine", "CreditNoteLine").replaceAll("Invoice", "CreditNote");
    const { createEInvoiceProvider } = await import("./einvoice-provider.mjs");
    const requests = [];
    const storage = "https://files.example.test/invoice.xml";
    const api = createEInvoiceProvider({
      root: () => root,
      companyId: () => "test-company",
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith("/inv_redirect/xml")) return new Response(null, { status: 302, headers: { Location: storage } });
        if (url.endsWith("/inv_invalid/xml")) return new Response(null, { status: 302, headers: { Location: "http://files.example.test/xml" } });
        if (url.endsWith("/inv_wrong_buyer/xml")) return new Response(xml.replaceAll("1345678901", "1999200000"));
        if (url.endsWith("/inv_credit/xml")) return new Response(creditXml, { headers: { "Content-Type": "application/xml" } });
        return new Response(xml, { headers: { "Content-Type": "application/xml" } });
      },
    });
    const main = { mainWindow: true };
    api.configure({ provider: "wafeq", taxpayerId: "buyer", grantId: "buyer-grant", sandboxBuyerPeppolId: "0235:1345678901", apiKey: "pk_test_fixture" }, main);
    api.configure({ provider: "azdan_dev", environment: "SANDBOX" }, main);
    const host = (op, data) => {
      assert.equal(op, "file");
      return api.downloadFile(data.transactionId, data.file, data);
    };
    await withHost(host, async () => {
      const receive = documentId => run("einvoice-inbox.fetchInbox", { documentId });
      const received = await receive("inv_redirect");
      assert.equal(received.json.ok, true, JSON.stringify(received.json));
      assert.equal(received.json.value.added, 1);
      assert.equal(requests[0].url, "https://api.wafeq.com/ae/v1/invoices/inv_redirect/xml");
      assert.equal(requests[0].options.headers["x-ae-taxpayer-id"], "buyer");
      assert.equal(requests[0].options.headers["x-ae-grant-id"], "buyer-grant");
      assert.equal(requests[1].url, storage);
      assert.equal(requests[1].options.headers, undefined);
      assert.equal((await receive("inv_redirect")).json.value?.skipped, 1);
      assert.equal(requests.length, 2);
      assert.match(JSON.stringify((await receive("inv_wrong_buyer")).json), /does not match/);
      assert.match(JSON.stringify((await receive("inv_invalid")).json), /invalid invoice download link/);
      const denied = await run("einvoice-inbox.fetchInbox", { documentId: "inv_blocked" }, "user-limited");
      assert.equal(denied.json.ok, false);
      assert.equal(requests.length, 4);
      const direct = await receive("inv_direct");
      assert.equal(direct.json.value?.added, 1, JSON.stringify(direct.json));
      const inbox = await run("einvoice-inbox.listInbox", {}, "user-admin", "GET");
      assert.equal(inbox.json.value?.fetchByDocumentId, true);
      assert.equal(inbox.json.value.rows.length, 2);
      const draft = await run("einvoice-inbox.inboxDraft", { id: "wafeq:sandbox:inv_redirect" }, "user-admin", "GET");
      assert.equal(draft.json.ok, true, JSON.stringify(draft.json));
      assert.deepEqual(draft.json.value.amounts, { net: 100, vat: 5, rounding: 0, payable: 105 });
      assert.equal((await booksQuery("select count(*)::int as n from purchases"))[0].n, 0);
      const credit = await receive("inv_credit");
      assert.equal(credit.json.ok, true, JSON.stringify(credit.json));
      assert.equal(credit.json.value?.added, 1);
      assert.match(credit.json.value?.message || "", /credit note/);
      const listed = await run("einvoice-inbox.listInbox", {}, "user-admin", "GET");
      assert.equal(listed.json.value.rows.find(row => row.id === "wafeq:sandbox:inv_credit")?.kind, "credit-note");
      const refused = await run("einvoice-inbox.inboxDraft", { id: "wafeq:sandbox:inv_credit" }, "user-admin", "GET");
      assert.equal(refused.json.ok, false);
      assert.match(JSON.stringify(refused.json), /debit note/);
      assert.equal((await receive("inv_credit")).json.value?.skipped, 1);
      assert.equal((await booksQuery("select count(*)::int as n from purchases"))[0].n, 0);
    });
  });
});

test("saving a receiving-capable provider also selects and enables the purchase inbox", async () => {
  await withBooks(async () => {
    await seedUae();
    let currentProvider = "aigentrix";
    await withHost((op, input) => {
      assert.equal(op, "configure");
      currentProvider = input.provider || currentProvider;
      return { provider: currentProvider, providerLabel: currentProvider, environment: "SANDBOX", keySaved: !input.removeKey };
    }, async () => {
      for (const provider of ["wafeq", "wafeq_live", "azdan_dev", "azdan"]) {
        const saved = await run("ae-einvoice.saveProviderConfig", { provider, environment: provider === "wafeq_live" ? "LIVE" : "SANDBOX" });
        assert.equal(saved.json.value?.receivingEnabled, true, JSON.stringify(saved.json));
        const [row] = await booksQuery("select einvoice_receive, einvoice_receive_provider from settings where id = 'company'");
        assert.equal(row.einvoice_receive, true);
        assert.equal(row.einvoice_receive_provider, provider);
        const inbox = await run("einvoice-inbox.listInbox", {}, "user-admin", "GET");
        assert.equal(inbox.json.value?.on, true);
        assert.equal(inbox.json.value?.fetchByDocumentId, provider === "wafeq" || provider === "wafeq_live");
      }
      const sendingOnly = await run("ae-einvoice.saveProviderConfig", { provider: "aigentrix", environment: "SANDBOX" });
      assert.equal(sendingOnly.json.value?.receivingEnabled, false);
      const [row] = await booksQuery("select einvoice_receive, einvoice_receive_provider from settings where id = 'company'");
      assert.equal(row.einvoice_receive_provider, "azdan");
      assert.equal(row.einvoice_receive, true);
      const refused = await run("ae-einvoice.saveProviderConfig", { provider: "wafeq" }, "user-limited");
      assert.equal(refused.json.ok, false);
    });
  });
});

test("Live validation checks the posted books and rejects a Send before claiming a submission", async () => {
  await withBooks(async () => {
    await seedUae();
    const checked = [];
    await withHost(async (op, data) => {
      if (op === "status") return { ready: true, provider: "wafeq_live", providerLabel: "Wafeq Live", environment: "LIVE" };
      assert.equal(op, "submit");
      assert.equal(data.submit, false);
      assert.equal(data.expectedEnvironment, "LIVE");
      checked.push(JSON.parse(data.xml));
      return { ok: true };
    }, async () => {
      const invoice = await run("ae-einvoice.checkWithProvider", { kind: "invoice", id: "inv1" });
      assert.equal(invoice.json.value?.ok, true, JSON.stringify(invoice.json));
      assert.equal(checked[0].invoice_number, "FZ-INV/2026/0050");
      const refused = await send();
      assert.match(JSON.stringify(refused.json), /supports validation/);
      assert.equal((await row()).einvoice_request_key, null);
      assert.equal((await row()).einvoice_status, null);
      assert.equal(checked.length, 1);
      await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason) values ('cn1','CN-001','2026-11-21','c1','inv1',105,5,'Return')");
      await booksQuery("insert into credit_note_items (id, credit_note_id, item_id, description, quantity, unit_price, amount, vat_amount) values ('ci1','cn1','it1','Pump service',1,100,100,5)");
      await booksQuery("update invoices set einvoice_provider = 'wafeq', einvoice_entry_id = 'inv_sandbox' where id = 'inv1'");
      const rejectedCredit = await run("ae-einvoice.checkWithProvider", { kind: "credit-note", id: "cn1" });
      assert.equal(rejectedCredit.json.value?.ok, false, JSON.stringify(rejectedCredit.json));
      assert.equal(checked.length, 1);
      await booksQuery("update invoices set einvoice_provider = 'wafeq_live', einvoice_entry_id = 'inv_live' where id = 'inv1'");
      const credit = await run("ae-einvoice.checkWithProvider", { kind: "credit-note", id: "cn1" });
      assert.equal(credit.json.value?.ok, true, JSON.stringify(credit.json));
      assert.equal(checked[1].previous_document_id, "inv_live");
    });
  });
});

function signedReceipt(key, event, { time = Math.floor(Date.now() / 1000), body = JSON.stringify(event, null, 2) } = {}) {
  const signature = crypto.createHmac("sha256", key).update(`${event.id}.${time}.${body}`).digest("base64");
  return { headers: { "webhook-id": event.id, "webhook-timestamp": String(time), "webhook-signature": `v1,${signature}` }, body, method: "POST" };
}

function receivedEvent(mode = "sandbox") {
  return {
    id: "evt_receipt", type: "document.received", version: "1", environment: mode, test: false,
    created_at: "2026-11-28T07:00:00.000Z", participant_id: "0235:1345678901",
    data: { document_id: "inv_webhook", taxpayer_id: "txpay_buyer", grant_ids: ["tgr_buyer"], buyer_id: "0235:1345678901", status: "received" },
  };
}

async function waitForReceipt(ready) {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await ready()) return;
    await delay(25);
  }
  assert.fail("The queued receipt was not processed");
}

test("Wafeq webhook validates raw bytes, persists until the company opens, and handles a replay once", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-wafeq-hook-"));
  const key = crypto.randomBytes(32);
  const event = receivedEvent();
  let connection = null;
  const jobs = [];
  const start = () => startWafeqWebhook({
    root, port: 0, secrets: { sandbox: `whsec_${key.toString("base64")}` },
    connection: () => connection,
    receive: async (buyer, job) => { jobs.push([buyer, job]); },
  });
  let server = start();
  async function send(payload = signedReceipt(key, event), mode = "sandbox") {
    return fetch(`http://127.0.0.1:${server.address().port}/wafeq/${mode}`, payload);
  }
  async function close() {
    const done = once(server, "close");
    server.close();
    await done;
  }
  try {
    await once(server, "listening");
    const tampered = signedReceipt(key, event);
    tampered.body += " ";
    assert.equal((await send(tampered)).status, 401);
    assert.equal((await send(signedReceipt(key, event, { time: 1 }))).status, 401);
    assert.equal((await send(signedReceipt(key, { ...event, environment: "live" }))).status, 400);
    assert.equal((await send(signedReceipt(key, { ...event, test: true }))).status, 204);
    assert.equal((await send(signedReceipt(key, event), "live")).status, 404);
    assert.equal((await send()).status, 202);
    const queue = path.join(root, "books", "wafeq-receipts", "sandbox", "txpay_buyer");
    assert.deepEqual(fs.readdirSync(queue), ["evt_receipt.json"]);
    assert.deepEqual(jobs, []);
    await close();
    connection = { mode: "sandbox", taxpayerId: "txpay_buyer", grantId: "tgr_buyer", buyerPeppolId: "0235:1345678901" };
    server = start();
    await once(server, "listening");
    assert.equal((await send()).status, 202);
    await waitForReceipt(() => fs.existsSync(path.join(queue, "evt_receipt.done")));
    assert.equal((await send()).status, 202);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0][1].documentId, "inv_webhook");
  } finally {
    if (server.listening) await close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wafeq Live manual and automatic receipt share the inbox and do not post a bill", async () => {
  await withBooks(async root => {
    await seedUae();
    writeCompanyRegistry(root, { active: "main", companies: [{ id: "main", name: "Test Co", path: "books/pgdata" }] });
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null, moduleOn: ["einvWafeqLive"] });
    const saved = await run("ae-einvoice.saveProviderConfig", {
      provider: "wafeq_live", environment: "LIVE", confirmLive: true,
      liveTaxpayerId: "txpay_buyer", liveGrantId: "tgr_buyer", liveBuyerPeppolId: "0235:1345678901", apiKey: "live-fixture-key",
    });
    assert.equal(saved.json.value?.receivingEnabled, true, JSON.stringify(saved.json));
    const invoice = await run("ae-einvoice.einvoiceFile", { kind: "invoice", id: "inv1" }, "user-admin", "GET");
    const { createEInvoiceProvider } = await import("./einvoice-provider.mjs");
    const requests = [];
    const api = createEInvoiceProvider({
      root: () => root,
      companyId: () => "main",
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith("/inv_held/xml")) return Response.json({ error: "wallet_insufficient_funds" }, { status: 402 });
        return new Response(invoice.json.value.xml, { headers: { "Content-Type": "application/xml" } });
      },
    });
    const reserve = net.createServer().listen(0, "127.0.0.1");
    await once(reserve, "listening");
    const { port } = reserve.address();
    await new Promise(resolve => reserve.close(resolve));
    const key = crypto.randomBytes(32);
    const oldPort = process.env.SJMR_WAFEQ_WEBHOOK_PORT;
    const oldSecret = process.env.SJMR_WAFEQ_LIVE_WEBHOOK_SECRET;
    process.env.SJMR_WAFEQ_WEBHOOK_PORT = String(port);
    process.env.SJMR_WAFEQ_LIVE_WEBHOOK_SECRET = key.toString("base64");
    const server = startWafeqSupplierReceipt(root, "");
    try {
      await once(server, "listening");
      await withHost((op, data) => {
        assert.equal(op, "file");
        return api.downloadFile(data.transactionId, data.file, data);
      }, async () => {
        const event = receivedEvent("live");
        assert.equal((await run("einvoice-inbox.fetchWafeqNotification", {
          provider: "wafeq_live", documentId: event.data.document_id, receivedAt: event.created_at,
        })).status, 404);
        const reply = await fetch(`http://127.0.0.1:${port}/wafeq/live`, signedReceipt(key, event));
        assert.equal(reply.status, 202);
        const id = "wafeq:live:inv_webhook";
        await waitForReceipt(async () => (await booksQuery("select id from einvoice_inbox where id = $1", [id])).length === 1);
        const [receipt] = await booksQuery("select provider, environment, received_at from einvoice_inbox where id = $1", [id]);
        assert.equal(receipt.provider, "wafeq_live");
        assert.equal(receipt.environment, "production");
        assert.equal(new Date(receipt.received_at).toISOString(), event.created_at);
        assert.equal((await run("einvoice-inbox.fetchInbox", { documentId: "inv_webhook" })).json.value?.skipped, 1);
        assert.equal((await run("einvoice-inbox.fetchInbox", { documentId: "inv_manual" })).json.value?.added, 1);
        assert.equal(requests.length, 2);
        assert.equal(requests[0].options.headers["x-ae-taxpayer-id"], "txpay_buyer");
        assert.equal(requests[0].options.headers["x-ae-grant-id"], "tgr_buyer");
        const held = await run("einvoice-inbox.fetchInbox", { documentId: "inv_held" });
        assert.match(held.json.error, /document credit balance/);
        assert.equal((await booksQuery("select count(*)::int as n from purchases"))[0].n, 0);
      });
    } finally {
      const closed = once(server, "close");
      server.close();
      await closed;
      if (oldPort === undefined) delete process.env.SJMR_WAFEQ_WEBHOOK_PORT;
      else process.env.SJMR_WAFEQ_WEBHOOK_PORT = oldPort;
      if (oldSecret === undefined) delete process.env.SJMR_WAFEQ_LIVE_WEBHOOK_SECRET;
      else process.env.SJMR_WAFEQ_LIVE_WEBHOOK_SECRET = oldSecret;
    }
  });
});
