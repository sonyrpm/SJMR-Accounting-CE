// Fix 362 (harness copied from the Fix 350 test): a NEW invoice / purchase bill paid by cheque (PDC) is saved as a credit document AND the real Receipt / Payment voucher by
// cheque is made in the same save. Real books server, real bundle, real handlers (same harness as server-fns-host.test.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix362-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix362-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ invoices: { view: true, add: true }, purchases: { view: true, add: true }, receipts: { view: true }, vendorPayments: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
      ["s-view", "viewer", "Viewer", "VIEWER", "{}"],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await booksQuery("insert into inventory_categories (id, name) values ('cat1', 'Goods') on conflict do nothing").catch(() => {});
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    await booksQuery("update settings set tax_regime='IN', country_code='IN', currency='INR', state_code='27', vat_trn='27AAPFU0939F1ZV', legal_name='Seller Co', city='Bengaluru', pincode='560001', address='1 Test Road' where id='company'");
    const auth = await import("../src/lib/ensure-auth.ts");
    const { packSeed } = await import("../src/lib/tax/seed.ts");
    await auth.seedCoa(booksSql(), packSeed("IN").chart);
    await auth.replaceSeededTaxRates(booksSql(), packSeed("IN"));
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update settings set tax_regime='IN', country_code='IN', currency='INR', state_code='27', vat_trn='27AAPFU0939F1ZV', gst_einvoice_applicable=true, vat_rate=18 where id='company'");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}



const FAKE = { calls: [], secretSeen: [] };
const realFetch = globalThis.fetch;
const ACK = { AckNo: 112010000000123, AckDt: "2026-11-17 10:15:00", Irn: "a".repeat(64), SignedQRCode: "SIGNED-QR-TEXT", Status: "ACT" };
function installFake(mode = "ok") {
  FAKE.calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith("https://apisandbox.whitebooks.in")) return realFetch(url, init);
    FAKE.calls.push({ url: u, method: init.method, headers: init.headers, body: init.body });
    const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    if (u.includes("/einvoice/authenticate")) return json(200, { status_cd: "1", data: { AuthToken: "tok-1", TokenExpiry: "2026-11-17 16:00:00" } });
    if (u.includes("/type/GENERATE/")) {
      if (mode === "dup") return json(200, { status_cd: "0", error: { error_cd: "2150", message: "Duplicate IRN" }, data: { InfoDtls: [{ InfCd: "DUPIRN", Desc: ACK }] } });
      if (mode === "refuse") return json(200, { status_cd: "0", error: { error_cd: "2172", message: "Buyer GSTIN is invalid" } });
      return json(200, { status_cd: "1", data: ACK });
    }
    if (u.includes("/type/GENERATE_EWAYBILL/")) {
      if (mode === "ewb-dup") return json(200, { status_cd: "0", error: { error_cd: "4002", message: "E-way bill is already generated for this IRN" } });
      if (mode === "ewb-refuse") return json(200, { status_cd: "0", error: { error_cd: "4012", message: "Vehicle number is invalid" } });
      return json(200, { status_cd: "1", data: { EwbNo: 281000000123, EwbDt: "2026-11-17 10:30:00", EwbValidTill: "2026-11-18 23:59:00" } });
    }
    if (u.includes("/type/GETEWAYBILLIRN/")) return json(200, { status_cd: "1", data: { EwbNo: 281000000777, EwbDt: "2026-11-16 09:00:00", EwbValidTill: "2026-11-17 23:59:00" } });
    return json(404, { status_cd: "0", error: { message: "no" } });
  };
}

async function india(run) {
  await run("masters.saveItem", { name: "Probe", unit: "NOS", item_kind: "INVENTORY", stock_qty: 0 });
  const cat = (await booksQuery("select id from inventory_categories order by name limit 1"))[0];
  const item = await run("masters.saveItem", { name: "Pen box", unit: "NOS", item_kind: "SERVICE", category_id: cat && cat.id, unit_price: 100, hsn_code: "998599", is_active: true });
  assert.equal(item.json.ok, true, JSON.stringify(item.json));
  const itemId = item.json.value.id || item.json.value;
  await booksQuery("update customers set trn = '27AAGCB1286Q000', city='Mumbai', pincode='400001', address='5 Test Lane' where id = 'c1'");
  await booksQuery("update places_of_supply set is_default = false");
  await booksQuery("insert into places_of_supply (id, name, code, sort_order, is_active, is_default) values ('place-in-27','Maharashtra','27',1,true,true), ('place-in-29','Karnataka','29',2,true,false) on conflict (id) do update set is_default = excluded.is_default, is_active = true");
  await booksQuery("update customers set trn = '29AAACH7409R1ZX', city='Bengaluru', pincode='560001', address='5 Test Lane', place_of_supply_id = 'place-in-29' where id = 'c1'");
  const place = { id: "place-in-29" };
  const rate = (await booksQuery("select id, name, rate from tax_rates where is_active = true and rate = 18 limit 1").catch(() => []))[0];
  assert.ok(rate, "an 18% GST rate exists");
  const sale = await run("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-11-10", paymentMethod: "CREDIT", placeOfSupplyId: place && place.id, items: [{ itemId, description: "Pen box", quantity: 2, unitPrice: 100, amount: 200, vatAmount: 36, taxRateId: rate.id, taxName: rate.name, taxPercent: 18 }] });
  assert.equal(sale.json.ok, true, JSON.stringify(sale.json));
  return sale.json.value.id;
}
const SECRETS = ["cid-secret-id-1234", "csecret-value-5678", "Pw-secret-9"];
const config = { environment: "SANDBOX", email: "me@example.com", username: "BVMGSP", ipAddress: "203.0.113.10", sandboxGstin: "29AAGCB1286Q000", clientId: SECRETS[0], clientSecret: SECRETS[1], password: SECRETS[2] };

test("Fix 362: send an India invoice to the portal: IRN saved, document locked, secrets never in the books", async () => {
  await withBooks(async () => {
    try {
      installFake("ok");
      const id = await india(run);
      // not set up yet: refused in plain words
      const early = await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      assert.equal(early.json.ok, false);
      assert.match(JSON.stringify(early.json), /not complete/);
      // a viewer cannot save credentials; the admin can
      const denied = await run("gst-einvoice.saveGstPortalConfig", config, "user-viewer");
      assert.equal(denied.json.ok, false);
      const saved = await run("gst-einvoice.saveGstPortalConfig", config);
      assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
      const st = (await run("gst-einvoice.gstPortalStatus", {}, "user-admin", "GET")).json;
      assert.equal(st.ok, true, JSON.stringify(st));
      assert.equal(st.value.ready, true);
      for (const s of SECRETS) assert.ok(!JSON.stringify(st).includes(s), "status never returns a secret");
      const test = (await run("gst-einvoice.testGstPortal", {})).json;
      assert.equal(test.value.ok, true, JSON.stringify(test));
      // send
      const sent = await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      assert.equal(sent.json.ok, true, JSON.stringify(sent.json));
      assert.equal(sent.json.value.ok, true, JSON.stringify(sent.json.value));
      const gen = FAKE.calls.find((c) => c.url.includes("/type/GENERATE/"));
      assert.ok(gen, "the generate call was made");
      assert.equal(gen.headers["auth-token"], "tok-1");
      assert.equal(gen.headers.client_id, SECRETS[0]);
      const body = JSON.parse(gen.body);
      assert.equal(body.DocDtls.Typ, "INV");
      assert.equal(body.SellerDtls.Gstin, "29AAGCB1286Q000", "sandbox test GSTIN is sent");
      assert.equal(gen.headers.gstin, "29AAGCB1286Q000");
      assert.equal(body.ValDtls.TotInvVal, 236);
      // stored: state, lock, GST details
      const row = (await booksQuery("select einvoice_provider, einvoice_status, einvoice_entry_id, einvoice_sent_at from invoices where id = $1", [id]))[0];
      assert.equal(row.einvoice_provider, "whitebooks");
      assert.equal(row.einvoice_status, "IRN_GENERATED");
      assert.equal(row.einvoice_entry_id, "a".repeat(64));
      assert.ok(row.einvoice_sent_at);
      const extra = (await run("gst-extra.getGstExtra", { id }, "user-admin", "GET")).json.value;
      assert.equal(extra.irn, "a".repeat(64));
      assert.equal(extra.ackNo, "112010000000123");
      assert.equal(extra.ackDate, "2026-11-17");
      assert.equal(extra.signedQr, "SIGNED-QR-TEXT");
      // second send, edit and delete are refused
      const again = await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      assert.match(JSON.stringify(again.json), /already has an IRN/);
      const edit = await run("sales.saveInvoice", { id, customerId: "c1", invoiceDate: "2026-11-10", paymentMethod: "CREDIT", items: [{ description: "Pen box", quantity: 3, unitPrice: 100, amount: 300, vatAmount: 54 }] });
      assert.equal(edit.json.ok, false);
      assert.match(JSON.stringify(edit.json), /IRN from the e-invoice portal/);
      // with the switch off nothing is locked
      await booksQuery("update settings set gst_einvoice_applicable = false where id = 'company'");
      const free = await run("sales.saveInvoice", { id, customerId: "c1", invoiceDate: "2026-11-10", paymentMethod: "CREDIT", items: [{ description: "Pen box", quantity: 3, unitPrice: 100, amount: 300, vatAmount: 54 }] });
      assert.doesNotMatch(JSON.stringify(free.json), /IRN from the e-invoice portal/);
      await booksQuery("update settings set gst_einvoice_applicable = true where id = 'company'");
      // no secret anywhere in the books
      for (const table of ["settings", "audit_logs", "invoices", "gst_doc_extra"]) {
        const text = JSON.stringify(await booksQuery(`select * from ${table}`));
        for (const s of SECRETS) assert.ok(!text.includes(s), `${table} holds no secret`);
      }
      assert.equal(Number((await booksQuery("select count(*) n from audit_logs where action = 'GST_EINVOICE_IRN'"))[0].n), 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test("Fix 362: a refusal by the portal is shown, nothing is locked, and a duplicate is read back", async () => {
  await withBooks(async () => {
    try {
      const id = await india(run);
      await run("gst-einvoice.saveGstPortalConfig", config);
      installFake("refuse");
      const r = await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      assert.equal(r.json.value.ok, false);
      assert.match(r.json.value.error, /Buyer GSTIN is invalid/);
      const row = (await booksQuery("select einvoice_status, einvoice_sent_at from invoices where id = $1", [id]))[0];
      assert.equal(row.einvoice_status, "SJMR_FAILED");
      assert.equal(row.einvoice_sent_at, null);
      // the document can still be edited (not locked)
      installFake("dup");
      const d = await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      assert.equal(d.json.value.ok, true, JSON.stringify(d.json));
      assert.match(d.json.value.message, /already had this document/);
      const row2 = (await booksQuery("select einvoice_status, einvoice_entry_id from invoices where id = $1", [id]))[0];
      assert.equal(row2.einvoice_status, "IRN_GENERATED");
      assert.equal(row2.einvoice_entry_id, "a".repeat(64));
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

const EWB = { distance: 120, mode: "1", vehicleNo: "kl07 cd-1234", vehicleType: "R", transporterId: "", transporterName: "Self" };

test("Fix 364: the e-way bill is made from the IRN, saved with the invoice, refusals and a duplicate are handled", async () => {
  await withBooks(async () => {
    try {
      installFake("ok");
      const id = await india(run);
      await run("gst-einvoice.saveGstPortalConfig", config);
      // no IRN yet
      const early = await run("gst-einvoice.generateEwayBill", { id, ...EWB });
      assert.equal(early.json.ok, false);
      assert.match(JSON.stringify(early.json), /no IRN yet/);
      assert.equal((await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id })).json.value.ok, true);
      // a bad vehicle number is refused before anything leaves the PC
      const calls = FAKE.calls.length;
      const bad = await run("gst-einvoice.generateEwayBill", { id, ...EWB, vehicleNo: "NOT A VEHICLE" });
      assert.equal(bad.json.value.ok, false);
      assert.match(bad.json.value.error, /vehicle number/);
      assert.equal(FAKE.calls.length, calls, "nothing was sent");
      // the portal refuses
      installFake("ewb-refuse");
      const refused = await run("gst-einvoice.generateEwayBill", { id, ...EWB });
      assert.equal(refused.json.value.ok, false);
      assert.match(refused.json.value.error, /Vehicle number is invalid/);
      assert.equal((await run("gst-extra.getGstExtra", { id }, "user-admin", "GET")).json.value.eWayNo, "");
      // success
      installFake("ok");
      const made = await run("gst-einvoice.generateEwayBill", { id, ...EWB });
      assert.equal(made.json.value.ok, true, JSON.stringify(made.json));
      assert.equal(made.json.value.ewayNo, "281000000123");
      const sent = JSON.parse(FAKE.calls.find((c) => c.url.includes("GENERATE_EWAYBILL")).body);
      assert.equal(sent.Irn, "a".repeat(64));
      assert.equal(sent.VehNo, "KL07CD1234", "spaces and dashes are removed");
      assert.equal(sent.Distance, 120);
      assert.equal(FAKE.calls.find((c) => c.url.includes("GENERATE_EWAYBILL")).headers.gstin, "29AAGCB1286Q000", "the sandbox test GSTIN is used");
      const extra = (await run("gst-extra.getGstExtra", { id }, "user-admin", "GET")).json.value;
      assert.equal(extra.eWayNo, "281000000123");
      assert.equal(extra.eWayDate, "2026-11-17");
      assert.equal(extra.vehicleNo, "KL07CD1234");
      assert.equal(extra.eWayDistance, "120", "Fix 366: distance, mode and times are saved for the e-way bill sheet");
      assert.equal(extra.eWayMode, "1");
      assert.equal(extra.eWayGenerated, "2026-11-17 10:30:00");
      assert.equal(extra.eWayValidTill, "2026-11-18 23:59:00");
      assert.equal(extra.irn, "a".repeat(64), "the IRN is still there");
      // a second one is refused
      const again = await run("gst-einvoice.generateEwayBill", { id, ...EWB });
      assert.match(JSON.stringify(again.json), /already has the e-way bill/);
      assert.equal(Number((await booksQuery("select count(*) n from audit_logs where action = 'GST_EWAY_BILL'"))[0].n), 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test("Fix 364: an e-way bill the portal already holds for the IRN is read back", async () => {
  await withBooks(async () => {
    try {
      installFake("ok");
      const id = await india(run);
      await run("gst-einvoice.saveGstPortalConfig", config);
      await run("gst-einvoice.sendGstEinvoice", { kind: "invoice", id });
      installFake("ewb-dup");
      const r = await run("gst-einvoice.generateEwayBill", { id, ...EWB });
      assert.equal(r.json.value.ok, true, JSON.stringify(r.json));
      assert.match(r.json.value.message, /already had this e-way bill/);
      assert.equal(r.json.value.ewayNo, "281000000777");
      assert.ok(FAKE.calls.some((c) => c.url.includes("GETEWAYBILLIRN")));
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
