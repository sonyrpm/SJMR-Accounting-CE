// Fix 629 on real books (books server + the real action bundle): a business customer without a TRN, an export and an exempt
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix629-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
}
const run = (name, data, method = "POST") => call("/__desktop/fn", { name, method, data, userId: "user-admin" });

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix629-"));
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

const details = (o) => JSON.stringify(o);
async function seed() {
  await booksQuery(`update settings set einvoice_enabled = true, einvoice_free_plan = true, company_name = 'Al Noor Trading',
    legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai',
    trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism', einvoice_exempt_reason = 'DL8.46.2' where id = 'company'`);
  await booksQuery(`insert into customers (id, customer_code, name, trn, address, city, buyer_type, party_details) values
    ('cb','C-B','Gulf Builders LLC','','Street 4, Abu Dhabi','Abu Dhabi','business',$1),
    ('cx','C-X','Export Traders Pty','','1 George St','Perth',null,$2),
    ('ce','C-E','Noor Homes LLC','134567890123003','Street 9, Abu Dhabi','Abu Dhabi',null,$3),
    ('cc','C-C','Ali Hassan','','Villa 3, Ajman','Ajman','consumer',null)`,
  [details({ registration_number: "CN-1234567", registration_type: "TL", registration_authority: "Abu Dhabi DED" }),
   details({ country_code: "AU", subdivision: "WA" }),
   details({ registration_number: "112345679000001", registration_type: "TL", registration_authority: "Abu Dhabi DED" })]);
  await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','P-1','Pump',100,'NOS',false,'84137000')`);
  const inv = async (id, no, cust, kind, vat) => {
    await booksQuery(`insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, discount, vat_amount, total_amount, balance, status, vat_kind, payment_method)
      values ($1,$2,'2026-12-07',$3,100,0,$4,$5,$5,'ISSUED',$6,'CREDIT')`, [id, no, cust, vat, 100 + vat, kind]);
    await booksQuery(`insert into invoice_items (id, invoice_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order) values ($1,$2,'it1','Pump',1,100,100,$3,0)`, [`${id}-1`, id, vat]);
  };
  await inv("ib", "INV-B", "cb", "STANDARD", 5);
  await inv("ix", "INV-X", "cx", "ZERO", 0);
  await inv("ie", "INV-E", "ce", "EXEMPT", 0);
  await inv("ic", "INV-C", "cc", "STANDARD", 5);
  await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason) values ('ne','CN-E','2026-12-07','ce','ie',100,0,'Price changed')");
  await booksQuery("insert into credit_note_items (id, credit_note_id, item_id, description, quantity, unit_price, amount, vat_amount) values ('ne-1','ne','it1','Pump',1,100,100,0)");
}

test("Fix 629: business without TRN, export and exempt files are built; consumer not in scope; archive kept", async () => {
  await withBooks(async () => {
    await seed();
    const file = async (kind, id) => (await run("ae-einvoice.einvoiceFile", { kind, id }, "GET")).json.value;
    for (const [kind, id, expect] of [
      ["invoice", "ib", /<cbc:EndpointID schemeID="0235">9900000098</],
      ["invoice", "ix", /<cbc:ProfileExecutionID>00000001</],
      ["invoice", "ie", /<cbc:InvoiceTypeCode>480</],
      ["credit-note", "ne", /<cbc:CreditNoteTypeCode>81</],
    ]) {
      const f = await file(kind, id);
      assert.deepEqual(f.problems, [], `${id}: ${f.problems.join(" | ")}`);
      assert.match(f.xml, expect);
    }
    const applies = async (id) => (await run("ae-einvoice.einvoiceApplies", { kind: "invoice", id }, "GET")).json.value;
    assert.equal((await applies("ib")).applies, true, "business without a TRN is e-invoiced");
    const consumer = await applies("ic");
    assert.equal(consumer.applies, false);
    assert.match(consumer.notice, /marked as a consumer/);

    const marked = await run("ae-einvoice.markEInvoiceSent", { kind: "invoice", id: "ib" });
    assert.ok(marked.json.value?.sentAt, JSON.stringify(marked.json));
    const [kept] = await booksQuery("select einvoice_archive_xml, einvoice_archived_at from invoices where id = 'ib'");
    assert.match(kept.einvoice_archive_xml, /9900000098/);
    assert.ok(kept.einvoice_archived_at);
    const archive = (await run("ae-einvoice.einvoiceArchive", { from: "2026-12-01", to: "2026-12-31" }, "GET")).json.value;
    assert.equal(archive.rows.length, 1);
    assert.equal(archive.rows[0].fileName, "invoices/INV-B.xml");
    assert.equal(archive.rows[0].content, kept.einvoice_archive_xml);
    assert.ok(archive.rows[0].sentAt);
  });
});
