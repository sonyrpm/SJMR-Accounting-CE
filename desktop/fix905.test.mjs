// Fix 905: a document that only a Sandbox test locked is free for the real send, with every provider (Fix 904 had it for Wafeq Live only).
// Fix 906: a real e-invoice is always locked once it is approved, with every provider; the switch is for Sandbox tests.
// Real books server, real provider module, a fake provider with the answers of its API description.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createEInvoiceProvider } from "./einvoice-provider.mjs";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOST_TOKEN = "host-token-test", MAIN = { mainWindow: true };
let booksRoot = "", bundleDir = "";
async function run(name, data, userId = "user-admin") {
  const headers = { "x-sjmr-host-token": HOST_TOKEN, ...(await windowSessionHeaders(userId, booksRoot)) }, body = JSON.stringify({ name, method: "POST", data, userId });
  const req = { method: "POST", headers, socket: { remoteAddress: "127.0.0.1" }, on(event, fn) { if (event === "data") fn(Buffer.from(body)); if (event === "end") fn(); } };
  const res = { statusCode: 0, text: "", setHeader() {}, end(t) { this.text = String(t || ""); } };
  await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
  return JSON.parse(res.text || "{}");
}
async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix905-")), previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    if (!bundleDir) {
      const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
      bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix905-bundle-"));
      await buildServerFns({ outDir: path.join(bundleDir, "server-fns") }); process.env.SJMR_SERVER_FNS_DIR = bundleDir;
    }
    await initBooks(root); booksRoot = root; writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null, moduleOn: ["einvWafeqSandbox"] });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    for (const [id, role, perms] of [["admin", "ADMIN", "{}"], ["sales", "SALES", JSON.stringify({ invoices: { view: true, edit: true } })]]) await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$3,$4,$5,true,'plain$x')", [`s-${id}`, `user-${id}`, id, role, perms]);
    await booksQuery(`update settings set hi_sec_pin = 'plain$1234', einvoice_enabled = true, einvoice_free_plan = false, einvoice_auto_lock = true, company_name = 'Al Noor Trading',
      legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai', trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism' where id = 'company'`);
    await booksQuery("insert into customers (id, customer_code, name, trn, address, city) values ('c1','C-1','Gulf Pumps LLC','134567890123003','Street 4, Abu Dhabi','Abu Dhabi')");
    await booksQuery("insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','P-1','Copper pipe',10,'KG',false,'74111000')");
    for (const n of [1, 2, 3]) {
      await booksQuery(`insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, discount, vat_amount, total_amount, balance, status, vat_kind, payment_method) values ($1,$2,current_date,'c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT')`, [`inv${n}`, `INV-${n}`]);
      await booksQuery("insert into invoice_items (id, invoice_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order) values ($1,$2,'it1','Copper pipe',10,10,100,5,0)", [`ii${n}`, `inv${n}`]);
    }
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
/** The real provider module on a fake AZDAN / Aigentrix / Wafeq Sandbox; every request is kept. */
function provider(root) {
  const log = [], w = { log, delivered: true, lost: false };
  w.api = createEInvoiceProvider({ root: () => root, companyId: () => "test-company", fetchImpl: async (url, o) => {
    const u = new URL(url), req = { m: o.method, host: u.hostname, at: u.pathname, q: u.searchParams, key: o.headers["Idempotency-Key"], body: o.body && o.body.startsWith("{") ? JSON.parse(o.body) : null };
    log.push(req);
    const test = u.hostname.includes("-dev") || log.filter((x) => x.body?.environment).at(-1)?.body.environment === "test";
    if (u.hostname.includes("wafeq")) return req.m === "POST" ? Response.json(req.at.endsWith("/validate") ? { valid: true, route: "delivery" } : { document_id: "inv_w", status: "queued" }) : Response.json({ delivery_status: "forwarded", tdd_status: "reported" });
    if (u.hostname.includes("aigentrix")) {
      if (req.m === "POST") { if (w.lost) throw new Error("socket hang up"); return Response.json({ success: true, valid: true, xsdValid: true, schematronValid: true, saved: true, submitTriggered: true, entryId: req.q.get("environment") === "LIVE" ? 900 : 100, entryStatus: "SUBMITTED" }); }
      if (req.at.endsWith("/eInvoiceEntry")) return Response.json({ content: [{ id: 901, documentId: req.q.get("searchString"), status: "PROCESSING" }] });
      return Response.json({ id: 1, status: "DELIVERED", taxStatus: "" });
    }
    if (req.m === "POST") return Response.json({ transactionId: req.body.environment === "test" ? "tx-test" : "tx-real", status: "queued", environment: req.body.environment }, { status: 202 });
    if (req.at.endsWith("/tdd")) return Response.json({ tdd: { status: "acknowledged" } });
    return Response.json({ transaction: { transactionId: "t", status: w.delivered ? "delivered" : "sending", environment: test ? "test" : "production" } });
  } });
  const c = MAIN;
  w.host = (op, d) => {
    if (op === "status") return { ...w.api.status(), mainWindow: true }; if (op === "prepareSubmission") return w.api.prepareSubmission(d.xml); if (op === "submit") return w.api.submitXml(d.xml, d);
    if (op === "entryStatus") return w.api.entryStatus(d.entryId, d.kind); if (op === "findEntry") return w.api.findEntry(d.documentId, d); throw new Error(op);
  };
  w.use = (name, environment) => w.api.configure({ provider: name, environment, confirmLive: environment === "LIVE" || undefined, apiKey: name === "wafeq" ? "pk_test_fixture" : "fixture-key-123", ...(name === "wafeq" ? { taxpayerId: "tx", grantId: "gr" } : {}) }, c);
  w.sends = () => log.filter((x) => x.m === "POST" && !x.at.endsWith("/validate"));
  return w;
}
async function withHost(host, fn) { const before = globalThis.__sjmrFnHost; globalThis.__sjmrFnHost = () => ({ ...before?.(), einvoiceProvider: async (...a) => host(...a) }); try { return await fn(); } finally { globalThis.__sjmrFnHost = before; } }
const act = async (name, id = "inv1") => { const r = await run(`ae-einvoice.${name}`, { kind: "invoice", id }); return r.value ?? r; };
const doc = async (id = "inv1") => (await booksQuery("select einvoice_provider as p, einvoice_env as e, einvoice_status as s, einvoice_entry_id as id, einvoice_sent_at is not null as locked from invoices where id = $1", [id]))[0];

test("AZDAN: a Sandbox test that was approved and locked does not block the real send; the real one is sent once and locked", async () => {
  await withBooks(async (root) => {
    const w = provider(root);
    await withHost(w.host, async () => {
      for (const [id, name] of [["inv1", "azdan"], ["inv2", "azdan_dev"], ["inv3", "wafeq"]]) {
        w.use(name, "SANDBOX"); let r = await act("sendToProvider", id); assert.equal(r.ok, true, JSON.stringify(r)); r = await act("refreshProviderStatus", id); assert.match(r.message, /now locked/); assert.equal((await doc(id)).locked, true);
        w.use("azdan", "LIVE"); w.delivered = false; r = await act("sendToProvider", id); assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`); const real = w.sends().at(-1); assert.equal(real.body.environment, "production");
        assert.deepEqual(Object.values(await doc(id)), ["azdan", "LIVE", "SUBMITTED", "tx-real", false], "the lock of the test is gone, the real send has its own entry");
        assert.ok((await booksQuery("select notes from audit_logs where entity_id = $1 and action = 'EINVOICE_UNLOCKED'", [id])).some((a) => /Sandbox test was removed/.test(a.notes)));
        const n = w.sends().length; assert.match(JSON.stringify(await act("sendToProvider", id)), /unresolved or existing/); assert.equal(w.sends().length, n);
        w.delivered = true; r = await act("refreshProviderStatus", id); assert.match(r.message, /now locked/); assert.match(JSON.stringify(await act("sendToProvider", id)), /unresolved or existing|already/); assert.equal(w.sends().length, n, "never twice");
      }
    });
  });
});

test("a mark made by hand still blocks the real send, also after a Sandbox test", async () => {
  await withBooks(async (root) => {
    const w = provider(root);
    await withHost(w.host, async () => {
      w.use("azdan", "SANDBOX"); w.delivered = false; await act("sendToProvider"); await act("markEInvoiceSent"); assert.equal((await doc()).locked, true);
      w.use("azdan", "LIVE"); const n = w.sends().length; assert.match(JSON.stringify(await act("sendToProvider")), /already marked as sent/); assert.equal(w.sends().length, n); assert.deepEqual([(await doc()).e, (await doc()).locked], ["SANDBOX", true]);
    });
  });
});

test("Aigentrix: the same, and a lost real answer is never read from the Sandbox entry", async () => {
  await withBooks(async (root) => {
    const w = provider(root);
    await withHost(w.host, async () => {
      w.use("aigentrix", "SANDBOX"); await act("sendToProvider"); assert.match((await act("refreshProviderStatus")).message, /now locked/); assert.equal((await doc()).id, "100");
      w.use("aigentrix", "LIVE"); w.lost = true; await act("sendToProvider"); assert.deepEqual([(await doc()).e, (await doc()).id, (await doc()).locked], ["LIVE", null, false]);
      await act("refreshProviderStatus"); assert.equal(w.log.filter((x) => x.m === "GET" && x.at.endsWith("/100")).length, 1, "only the refresh of the test read entry 100");
      w.lost = false; const r = await act("sendToProvider", "inv2"); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(w.sends().at(-1).q.get("environment"), "LIVE");
    });
  });
});

test("Fix 906: with the lock switch off a Sandbox test stays open and a real e-invoice is locked, with every provider", async () => {
  await withBooks(async (root) => {
    const w = provider(root);
    await booksQuery("update settings set einvoice_auto_lock = false");
    await withHost(w.host, async () => {
      for (const [id, name] of [["inv1", "azdan"], ["inv2", "aigentrix"]]) {
        w.use(name, "SANDBOX"); await act("sendToProvider", id); let r = await act("refreshProviderStatus", id); assert.doesNotMatch(r.message, /now locked/); assert.equal((await doc(id)).locked, false, `${name}: a test follows the switch`);
        w.use(name, "LIVE"); w.delivered = false; r = await act("sendToProvider", id); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal((await doc(id)).locked, false, "sent is not approved");
        w.delivered = true; r = await act("refreshProviderStatus", id); assert.match(r.message, /now locked/, name); assert.equal((await doc(id)).locked, true);
        assert.match(JSON.stringify(await run("sales.deleteInvoice", { id, hiSecPin: "1234" })), /locked|sent to the e-invoicing provider/i);
        assert.equal((await run("ae-einvoice.unlockEInvoice", { kind: "invoice", id, reason: "wrong customer", hiSecPin: "1234" })).ok, true); assert.equal((await doc(id)).locked, false, "the PIN and a reason still unlock it");
      }
    });
  });
});

test("Wafeq: the status of a credit note is read where Wafeq keeps every document", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ce5-wafeq-")), asked = [];
  try {
    const api = createEInvoiceProvider({ root: () => root, companyId: () => "test-company", fetchImpl: async (url) => {
      const at = new URL(url).pathname; asked.push(at);
      return at.endsWith("/invoices/cn_1") ? Response.json({ delivery_status: "delivered_confirmed", tdd_status: "reported" }) : Response.json({}, { status: 404 });
    } });
    api.configure({ provider: "wafeq", environment: "SANDBOX", apiKey: "pk_test_fixture", taxpayerId: "tx", grantId: "gr" }, MAIN);
    assert.deepEqual(await api.entryStatus("cn_1", "credit-note"), { ok: true, entryId: "cn_1", status: "DELIVERED_CONFIRMED", taxStatus: "REPORTED" });
    assert.match((await api.entryStatus("cn_2", "credit-note")).error, /does not know this credit note.*another TIN/);
    assert.ok(asked.every((at) => !at.includes("/credit-notes/")), asked.join(" "));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
