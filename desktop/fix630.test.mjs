// Fix 630 on real books: the e-credit note reason code (BTAE-03) chosen on the credit note page.
// (harness copied from Fix 629) (books server + the real action bundle): a business customer without a TRN, an export and an exempt
// invoice (and an exempt credit note) make e-invoice files (the Community Edition has no on-PC PINT AE check);
// a consumer is not e-invoiced; Mark as sent keeps the file in the archive, and the archive action returns it.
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
function jsonReq(body, headers = {}, ip = "127.0.0.1") {
  return { method: "POST", headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body) {
  const headers = { ...trusted, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix630-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
}
const run = (name, data, method = "POST") => call("/__desktop/fn", { name, method, data, userId: "user-admin" });

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix630-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')`);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function seed() {
  await booksQuery(`update settings set einvoice_enabled = true, einvoice_free_plan = true, company_name = 'Al Noor Trading',
    legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai',
    trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism' where id = 'company'`);
  await booksQuery("insert into customers (id, customer_code, name, trn, address, city) values ('c1','C-1','Noor Homes LLC','134567890123003','Street 9, Abu Dhabi','Abu Dhabi')");
  await booksQuery("insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','P-1','Pump',100,'NOS',false,'84137000')");
  await booksQuery(`insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, discount, vat_amount, total_amount, balance, status, vat_kind, payment_method)
    values ('i1','INV-1','2026-12-07','c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT')`);
  await booksQuery("insert into invoice_items (id, invoice_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order) values ('i1-1','i1','it1','Pump',1,100,100,5,0)");
  await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason) values ('n1','CN-1','2026-12-07','c1','i1',105,5,'Goods returned')");
  await booksQuery("insert into credit_note_items (id, credit_note_id, item_id, description, quantity, unit_price, amount, vat_amount) values ('n1-1','n1','it1','Pump',1,100,100,5)");
}

test("Fix 630: the reason code is guessed, can be chosen, goes into the file, and is fixed once the e-credit note is sent", async () => {
  await withBooks(async () => {
    await seed();
    const state = async () => (await run("ae-einvoice.creditReasonState", { id: "n1" }, "GET")).json.value;
    const first = await state();
    assert.equal(first.code, "DL8.61.1.D", "guessed from 'Goods returned'");
    assert.equal(first.chosen, false);
    assert.equal(first.editable, true);
    const saved = await run("ae-einvoice.saveCreditReason", { id: "n1", code: "DL8.61.1.C" });
    assert.equal(saved.json.value?.code, "DL8.61.1.C", JSON.stringify(saved.json));
    const file = (await run("ae-einvoice.einvoiceFile", { kind: "credit-note", id: "n1" }, "GET")).json.value;
    assert.match(file.xml, /<cbc:ResponseCode>DL8\.61\.1\.C<\/cbc:ResponseCode>/);
    const bad = await run("ae-einvoice.saveCreditReason", { id: "n1", code: "XYZ" });
    assert.match(JSON.stringify(bad.json), /official list/);
    const [audit] = await booksQuery("select count(*)::int as n from audit_logs where action = 'EINVOICE_CREDIT_REASON'");
    assert.equal(audit.n, 1);
    await run("ae-einvoice.markEInvoiceSent", { kind: "credit-note", id: "n1" });
    assert.equal((await state()).editable, false);
    const locked = await run("ae-einvoice.saveCreditReason", { id: "n1", code: "DL8.61.1.A" });
    assert.match(JSON.stringify(locked.json), /already sent/);
    assert.equal((await state()).code, "DL8.61.1.C");
  });
});
