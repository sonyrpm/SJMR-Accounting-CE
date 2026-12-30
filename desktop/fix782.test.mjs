// Fix 782: re-saving an older invoice repairs a stored unit price that does not give the saved net amount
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
const XML_DIR = process.env.FIX487_XML_DIR || "";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix782-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix782-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery(
      `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')`,
    );
    const auth = await import("../src/lib/ensure-auth.ts");
    await auth.seedCoa(booksSql());
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    await booksQuery(`update settings set einvoice_enabled = true, einvoice_free_plan = false, company_name = 'Al Noor Trading',
      legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai',
      trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism' where id = 'company'`);
    await booksQuery(`insert into customers (id, customer_code, name, trn, address, city) values ('c1','C-1','Gulf Pumps LLC','134567890123003','Street 4, Abu Dhabi','Abu Dhabi')`);
    await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','PMP-1','Pump',250,'NOS',false,'84137000')`);
    await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it2','VLV-1','Valve',100,'NOS',false,'84818000')`);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** What the invoice screen sends for a line: inclusive lines carry the rate incl. VAT as typed. */
const inclLine = (gross, quantity = 1, extra = {}) => ({ itemId: "it1", description: "Pump", quantity, unitPrice: gross, unitPriceIncl: gross, amount: 0, vatAmount: 0, ...extra });
const exclLine = (price, quantity = 1, extra = {}) => ({ itemId: "it2", description: "Valve", quantity, unitPrice: price, amount: price * quantity, vatAmount: 0, ...extra });
const invoice = (items, extra = {}) => ({ customerId: "c1", invoiceDate: "2026-11-26", paymentMethod: "CREDIT", taxRateId: "tax-vat5", vatKind: "STANDARD", items, ...extra });

async function save(items, extra = {}) {
  const r = await run("sales.saveInvoice", invoice(items, extra));
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  const id = r.json.value.id;
  const head = (await booksQuery("select * from invoices where id = $1", [id]))[0];
  const lines = await booksQuery("select * from invoice_items where invoice_id = $1 order by sort_order", [id]);
  return { id, head, lines, no: head.invoice_no };
}
const fig = (head) => [Number(head.subtotal) - Number(head.discount), Number(head.vat_amount), Number(head.total_amount), Number(head.round_off_amount || 0)].map((n) => Math.round(n * 100) / 100);
const r2 = (n) => Math.round(Number(n) * 100) / 100;

async function xmlOf(kind, id, name) {
  const f = await run("ae-einvoice.einvoiceFile", { kind, id }, "user-admin", "GET");
  assert.equal(f.json.ok, true, JSON.stringify(f.json));
  assert.deepEqual(f.json.value.problems, [], `${name}: ${JSON.stringify(f.json.value.problems)}`);
  if (XML_DIR) fs.writeFileSync(path.join(XML_DIR, `${name}.xml`), f.json.value.xml);
  return f.json.value.xml;
}
const tag = (xml, name) => [...xml.matchAll(new RegExp(`<cbc:${name}[^>]*>([^<]+)</cbc:${name}>`, "g"))].map((m) => Number(m[1]));

async function journalOf(id) {
  return booksQuery(
    `select l.account_code, l.debit, l.credit from voucher_lines l join vouchers v on v.id = l.voucher_id where v.source_type = 'Invoice' and v.source_id = $1`,
    [id],
  );
}


test("Fix 782: an older line price that does not give the saved net is repaired by an unchanged re-save", async () => {
  await withBooks(async () => {
    const saved = await save([inclLine(200, 1, { description: "Antiscalant" }), inclLine(25, 10, { description: "Filter yarn" })]);
    // a fresh save already keeps a price that gives the net amount
    const fresh = await booksQuery("select unit_price, amount from invoice_items where invoice_id = $1 and quantity = 10", [saved.id]);
    assert.equal(Number(fresh[0].unit_price), 23.809);
    // an older / imported line: price 23.8095, saved net 238.09
    await booksQuery("update invoice_items set unit_price = 23.8095 where invoice_id = $1 and quantity = 10", [saved.id]);
    const before = await run("ae-einvoice.einvoiceFile", { kind: "invoice", id: saved.id }, "user-admin", "GET");
    assert.ok(JSON.stringify(before.json.value.problems).includes("not quantity x price"), JSON.stringify(before.json.value.problems));
    const totals = await booksQuery("select subtotal, vat_amount, total_amount from invoices where id = $1", [saved.id]);
    const jBefore = await journalOf(saved.id);
    const open = await run("sales.getInvoice", { id: saved.id }, "user-admin", "GET");
    const doc = open.json.value;
    const again = await run("sales.saveInvoice", invoice(doc.items.map((it) => ({ itemId: it.itemId, description: it.description, quantity: it.quantity, unitPrice: it.unitPriceIncl ?? it.unitPrice, unitPriceIncl: it.unitPriceIncl, amount: 0, vatAmount: 0 })), { id: saved.id }));
    assert.equal(again.json.ok, true, JSON.stringify(again.json));
    const lines = await booksQuery("select quantity, unit_price, amount from invoice_items where invoice_id = $1 order by sort_order", [saved.id]);
    assert.equal(Number(lines[1].unit_price), 23.809);
    assert.equal(Number(lines[1].amount), 238.09);
    const after = await run("ae-einvoice.einvoiceFile", { kind: "invoice", id: saved.id }, "user-admin", "GET");
    assert.deepEqual(after.json.value.problems, [], JSON.stringify(after.json.value.problems));
    // nothing in the books moved
    assert.deepEqual(await booksQuery("select subtotal, vat_amount, total_amount from invoices where id = $1", [saved.id]), totals);
    assert.deepEqual(await journalOf(saved.id), jBefore);
  });
});

test("Fix 782: a price that already gives the net is left alone", async () => {
  await withBooks(async () => {
    const saved = await save([inclLine(210, 3, { description: "Pipe" })]);
    const before = await booksQuery("select unit_price from invoice_items where invoice_id = $1", [saved.id]);
    const open = await run("sales.getInvoice", { id: saved.id }, "user-admin", "GET");
    const doc = open.json.value;
    await run("sales.saveInvoice", invoice(doc.items.map((it) => ({ itemId: it.itemId, description: it.description, quantity: it.quantity, unitPrice: it.unitPriceIncl ?? it.unitPrice, unitPriceIncl: it.unitPriceIncl, amount: 0, vatAmount: 0 })), { id: saved.id }));
    const after = await booksQuery("select unit_price from invoice_items where invoice_id = $1", [saved.id]);
    assert.deepEqual(after, before);
  });
});
