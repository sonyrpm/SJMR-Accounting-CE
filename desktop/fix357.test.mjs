import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix357-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix357-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    if (regime) await booksQuery("update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'", [regime]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const run = async (name, data, method = "POST") => {
      const body = { name, method, data, userId: "check-admin" };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [["SJMR_HOST_OPEN_TOKEN", previous.token], ["SJMR_SERVER_FNS_DIR", previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const addInvoice = (id, no) => booksQuery("insert into invoices (id, invoice_no, customer_id, total_amount) values ($1,$2,'c1',100)", [id, no]);
const addCustomer = () => booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Customer','Address')");

test("Fix 357: India invoice extras are saved, read back, cleared and checked", () =>
  withBooks(async (run) => {
    await addCustomer();
    await addInvoice("i1", "INV-1");
    const first = await run("gst-extra.getGstExtra", { id: "i1" }, "GET");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.value.shipName, "");
    const bad = await run("gst-extra.saveGstExtra", { id: "i1", extra: { eWayNo: "123" } });
    assert.equal(bad.ok, false);
    assert.match(String(bad.error), /12 digits/);
    const badGstin = await run("gst-extra.saveGstExtra", { id: "i1", extra: { shipGstin: "XX" } });
    assert.equal(badGstin.ok, false);
    const ok = await run("gst-extra.saveGstExtra", { id: "i1", extra: { shipName: "Ship Co", shipAddress: "Line 1\nLine 2", eWayNo: "123456789012", vehicleNo: "mh 12 ab 1234", irn: "A".repeat(64), ackNo: "7", ackDate: "2026-11-10", signedQr: "abc.def.ghi", notAField: "x" } });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const back = (await run("gst-extra.getGstExtra", { id: "i1" }, "GET")).value;
    assert.equal(back.shipName, "Ship Co");
    assert.equal(back.shipAddress, "Line 1\nLine 2");
    assert.equal(back.vehicleNo, "MH12AB1234");
    assert.equal(back.irn, "a".repeat(64));
    assert.equal(back.notAField, undefined);
    const audit = await booksQuery("select count(*)::int n from audit_logs where action='GST_EXTRA_SAVED'");
    assert.equal(audit[0].n, 1);
    // all fields empty = the record is removed
    assert.equal((await run("gst-extra.saveGstExtra", { id: "i1", extra: {} })).ok, true);
    assert.equal((await booksQuery("select count(*)::int n from gst_doc_extra"))[0].n, 0);
    const nope = await run("gst-extra.saveGstExtra", { id: "missing", extra: { shipName: "X" } });
    assert.equal(nope.ok, false);
    assert.match(String(nope.error), /Save the invoice first/);
  }, "IN"));

test("Fix 357: a UAE company cannot use the India fields", () =>
  withBooks(async (run) => {
    await addCustomer();
    await addInvoice("i1", "INV-1");
    const r = await run("gst-extra.saveGstExtra", { id: "i1", extra: { shipName: "X" } });
    assert.equal(r.ok, false);
    assert.match(String(r.error), /India/);
    assert.equal((await run("gst-extra.getGstExtra", { id: "i1" }, "GET")).value.shipName, "");
  }));

test("Fix 357: minimum HSN / SAC digits is enforced on items only while set", () =>
  withBooks(async (run) => {
    await run("masters.saveItem", { name: "Probe", unit: "NOS", item_kind: "INVENTORY", stock_qty: 0 }); // makes the item catalog and its categories
    const cat = (await booksQuery("select id from inventory_categories order by name limit 1"))[0];
    const item = (hsn) => run("masters.saveItem", { name: `Item ${hsn}`, unit: "NOS", item_kind: "INVENTORY", category_id: cat.id, hsn_code: hsn, unit_price: 1, stock_qty: 0, min_stock: 0, is_active: true });
    await booksQuery("update settings set gst_hsn_min_digits=0 where id='company'");
    const a = await item("1234");
    assert.equal(a.ok, true, JSON.stringify(a));
    const s = await run("masters.saveSettings", { gst_hsn_min_digits: 6 });
    assert.equal(s.ok, true, JSON.stringify(s));
    const b = await item("5678");
    assert.equal(b.ok, false);
    assert.match(String(b.error), /at least 6 digits/);
    assert.equal((await item("997211")).ok, true);
    assert.equal((await run("masters.saveSettings", { gst_hsn_min_digits: 5 })).ok, false);
    const saved = await run("masters.saveSettings", { gst_einvoice_applicable: true, gst_doc_extras: false });
    assert.equal(saved.ok, true);
    const row = (await booksQuery("select gst_einvoice_applicable e, gst_doc_extras x, gst_hsn_min_digits h from settings where id='company'"))[0];
    assert.deepEqual([row.e, row.x, row.h], [true, false, 6]);
  }, "IN"));
