import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { toSheet } from "../src/lib/print-doc.ts";
import { previewDeliveryDoc } from "../src/lib/delivery-with-invoice.ts";
import { ensureLedgerSchema } from "../src/lib/books-repair.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn) {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix325-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix325-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const run = async (name, data, method = "POST") => {
      const body = { name, method, data, userId: "check-admin" };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // Prepare these temporary books through the same action path as the application.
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

const ensure = async (run) => {
  const r = await run("delivery.ensureDeliveryNote", { invoiceId: "invoice" });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.value;
};
const print = async (run, id) => {
  const r = await run("sales.getPrintDoc", { kind: "delivery-note", id }, "GET");
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.value.doc;
};
async function deliveryFixture() {
  await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Customer one'),('c2','C2','Customer two')");
  await booksQuery("insert into places_of_supply(id,name,is_active) values('p1','First place',true),('p2','Second place',true)");
  await booksQuery("insert into invoices(id,invoice_no,invoice_date,customer_id,total_amount,place_of_supply_id,place_of_supply_name) values('invoice','CHECK-1','2026-11-01','c1',200,'p1','First place')");
  await booksQuery("insert into invoice_items(id,invoice_id,description,extra_desc,quantity,unit_price,amount,unit_label,unit_factor,base_qty,sort_order) values('line','invoice','Pump','Serial ABC\nWarranty work',2,100,200,'CAN',20,40,0)");
}

test("Fix 325: unsupported old-schema settings save is rejected without saving a subset", async () => {
  await withBooks(async (run) => {
    await booksQuery("update settings set invoice_design='zoho',invoice_text_size='large',invoice_accent='#123456' where id='company'");
    await booksQuery("alter table settings drop column auto_download_pdf");
    const r = await run("masters.saveSettings", { company_name: "Requested name", invoice_design: "tally", auto_download_pdf: true });
    assert.equal(r.ok, false, "a missing preference must not silently succeed");
    const [row] = await booksQuery("select company_name,invoice_design,invoice_text_size,invoice_accent from settings where id='company'");
    assert.deepEqual(row, { company_name: "Synthetic checks", invoice_design: "zoho", invoice_text_size: "large", invoice_accent: "#123456" });
  });
});

test("Fix 325: audit failure rolls back the settings update and valid partial saves still work", async () => {
  await withBooks(async (run) => {
    await booksQuery("update settings set invoice_design='tally',invoice_accent='#123456' where id='company'");
    await booksQuery("alter table audit_logs add constraint fix325_reject_audit check(action <> 'BILL_SCAN_TEMPLATES')");
    await booksQuery("create sequence fix325_audit_attempts");
    await booksQuery("create function fix325_count_audit() returns trigger language plpgsql as $$ begin perform nextval('fix325_audit_attempts'); return NEW; end; $$");
    await booksQuery("create trigger fix325_audit_attempt before insert on audit_logs for each row when (NEW.action='BILL_SCAN_TEMPLATES') execute function fix325_count_audit()");
    const r = await run("masters.saveSettings", { invoice_design: "zoho", bill_scan_templates: "[]" });
    assert.equal(r.ok, false);
    assert.equal((await booksQuery("select is_called from fix325_audit_attempts"))[0].is_called, true, "the intended audit insert must actually be reached");
    assert.equal((await booksQuery("select invoice_design from settings where id='company'"))[0].invoice_design, "tally");
    await booksQuery("drop trigger fix325_audit_attempt on audit_logs");
    await booksQuery("drop function fix325_count_audit()");
    await booksQuery("drop sequence fix325_audit_attempts");
    await booksQuery("alter table audit_logs drop constraint fix325_reject_audit");
    const saved = await run("masters.saveSettings", { auto_download_pdf: true });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const [prefs] = await booksQuery("select auto_download_pdf,invoice_design,invoice_accent from settings where id='company'");
    assert.deepEqual(prefs, { auto_download_pdf: true, invoice_design: "tally", invoice_accent: "#123456" });
  });
});

test("Fix 325: saved delivery note retains extra text and chosen unit with preview parity", async () => {
  await withBooks(async (run) => {
    await deliveryFixture();
    const note = await ensure(run);
    const doc = await print(run, note.id);
    assert.equal(doc.items[0].extraDesc, "Serial ABC\nWarranty work");
    assert.equal(doc.items[0].unit, "CAN");
    assert.equal(doc.items[0].quantity, 2, "base quantity must not replace the entered quantity");
    const preview = previewDeliveryDoc({ invoiceNo: "CHECK-1", invoiceDate: "2026-11-01", customerName: "Customer one", items: [{ description: "Pump", extraDesc: "Serial ABC\nWarranty work", quantity: 2, unit: "CAN" }] }, note.doNo);
    const actual = toSheet("delivery-note", doc).items[0];
    const planned = toSheet("delivery-note", preview).items[0];
    for (const key of ["description", "extraDesc", "quantity", "unit", "unitPrice", "amount", "vatAmount"]) assert.equal(actual[key], planned[key], key);
    const [saved] = await booksQuery("select extra_desc,unit_label,unit_factor,base_qty from delivery_note_items where delivery_note_id=$1", [note.id]);
    assert.equal(saved.extra_desc, doc.items[0].extraDesc);
    assert.deepEqual([saved.unit_label, Number(saved.unit_factor), Number(saved.base_qty)], ["CAN", 20, 40]);
  });
});

test("Fix 325: header-only invoice edit refreshes the same note, clears place, audits once and posts no stock or journal", async () => {
  await withBooks(async (run) => {
    await deliveryFixture();
    const note = await ensure(run);
    const before = await booksQuery("select (select count(*)::int from stock_movements) as stock,(select count(*)::int from vouchers) as journals");
    await booksQuery("update invoices set customer_id='c2',invoice_date='2026-11-02',place_of_supply_id='p2',place_of_supply_name='Second place' where id='invoice'");
    const updated = await ensure(run);
    assert.equal(updated.id, note.id);
    assert.equal(updated.doNo, note.doNo);
    assert.equal(updated.refreshed, true);
    const doc = await print(run, note.id);
    assert.deepEqual([doc.customerName, doc.doDate, doc.placeOfSupplyName], ["Customer two", "2026-11-02", "Second place"]);
    const again = await ensure(run);
    assert.equal(again.refreshed, false);
    assert.equal((await booksQuery("select count(*)::int as n from audit_logs where action='UPDATE_DELIVERY_NOTE'"))[0].n, 1);
    await booksQuery("update invoices set place_of_supply_id=null,place_of_supply_name=null where id='invoice'");
    assert.equal((await ensure(run)).refreshed, true);
    assert.equal((await print(run, note.id)).placeOfSupplyName, "");
    assert.deepEqual(await booksQuery("select (select count(*)::int from stock_movements) as stock,(select count(*)::int from vouchers) as journals"), before);
  });
});

test("Fix 325: extra-only and conversion-only edits refresh the delivery note without replacing quantity", async () => {
  await withBooks(async (run) => {
    await deliveryFixture();
    const note = await ensure(run);
    await booksQuery("update invoice_items set extra_desc='Updated serial information' where id='line'");
    assert.equal((await ensure(run)).refreshed, true);
    assert.equal((await print(run, note.id)).items[0].extraDesc, "Updated serial information");
    await booksQuery("update invoice_items set unit_factor=30,base_qty=60 where id='line'");
    assert.equal((await ensure(run)).refreshed, true);
    const [row] = await booksQuery("select quantity,unit_label,unit_factor,base_qty from delivery_note_items where delivery_note_id=$1", [note.id]);
    assert.deepEqual([Number(row.quantity), row.unit_label, Number(row.unit_factor), Number(row.base_qty)], [2, "CAN", 30, 60]);
  });
});

test("Fix 325: old books acquire a nullable delivery description column idempotently", async () => {
  await withBooks(async () => {
    await booksQuery("alter table delivery_note_items drop column if exists extra_desc");
    const sql = { query: (q, p = []) => booksQuery(q, p) };
    await ensureLedgerSchema(sql);
    await ensureLedgerSchema(sql);
    const [column] = await booksQuery("select is_nullable,data_type from information_schema.columns where table_name='delivery_note_items' and column_name='extra_desc'");
    assert.deepEqual(column, { is_nullable: "YES", data_type: "text" });
  });
});

test("Fix 325: patched ExcelJS UUID dependency preserves workbook values, formulas, styles and extended icons", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Synthetic check");
  sheet.addRow(["Amount", "Formula"]);
  sheet.addRow([1234.56, { formula: "A2*2", result: 2469.12 }]);
  sheet.getCell("A2").numFmt = "#,##0.00";
  sheet.addConditionalFormatting({ ref: "A2:A3", rules: [{ type: "iconSet", iconSet: "3Stars", cfvo: [{ type: "percent", value: 0 }, { type: "percent", value: 33 }, { type: "percent", value: 67 }] }] });
  const bytes = await book.xlsx.writeBuffer();
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(bytes);
  assert.equal(loaded.worksheets[0].getCell("A2").value, 1234.56);
  assert.equal(loaded.worksheets[0].getCell("B2").value.result, 2469.12);
  assert.equal(loaded.worksheets[0].getCell("A2").numFmt, "#,##0.00");
  assert.equal(loaded.worksheets[0].conditionalFormattings[0].rules[0].iconSet, "3Stars");
});
