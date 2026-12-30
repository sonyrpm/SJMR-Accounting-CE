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
import JSZip from "jszip";
import { quotationDetails, validateQuotationDetails, quotationFilename, quotationReview, quotationTaxLines } from "../src/lib/quotation.ts";
import { quotationExportModel } from "../src/lib/quotation-export-model.ts";
import { quotationPages, quotationWrap } from "../src/lib/quotation-pages.ts";
import { quotationXlsx } from "../src/lib/quotation-export-xlsx.ts";
import { quotationDocx } from "../src/lib/quotation-export-docx.ts";
import { exportBooksFrom, restoreBooksTables } from "../src/lib/local-backup.ts";
import { ensureLedgerSchema } from "../src/lib/books-repair.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix327-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix327-"));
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

const fixture = () => ({
  quotationDate: "2026-11-15", validUntil: "2026-12-15", customerId: "c1", terms: "Payment on approval", salesPerson: "Test preparer", notes: "PRIVATE DO NOT EXPORT", discount: 0,
  quotation: quotationDetails({ layoutMode: "professional", subject: "Transfer pump system", siteLocation: "Test site", introduction: "Following our inspection.\nScope follows.", scopeNotes: "Include installation.", warrantyTerms: "Warranty to be agreed", additionalTerms: "No invented promises" }),
  items: [18000,2800,3500,11000,7400,9000,11000,10000].map((price, index) => ({ id: `line${index}`, itemId: null, description: `Pump / service ${index + 1}`, extraDesc: `Model ${index}\n  Specification ±25 mm\nمضخة مياه`, quantity: 1, unitCode: index < 3 ? "NOS" : "LOT", unitPrice: price, amount: 1, vatAmount: 999 })),
});
const call = async (run, name, data, method = "POST") => {
  const result = await run(name, data, method);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};
const counts = async () => {
  const output = {};
  for (const table of ["items", "vouchers", "voucher_lines", "stock_movements"]) output[table] = Number((await booksQuery(`select count(*) n from ${table}`))[0].n);
  return output;
};
async function customer() { await booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Synthetic customer','Test address')"); }

test("Fix 327: free-text quotation saves, validity edits reload, print is authorized saved data, conversion has no posting", async () => {
  await withBooks(async (run) => {
    await customer();
    const before = await counts();
    const input = fixture();
    const saved = await call(run, "quotes.saveQuotation", input);
    const loaded = await call(run, "quotes.getQuotation", { id: saved.id }, "GET");
    assert.equal(loaded.quotation.layoutMode, "professional");
    assert.equal(loaded.items.length, 8);
    assert.equal(loaded.subtotal, 72700); assert.equal(loaded.vatAmount, 3635); assert.equal(loaded.totalAmount, 76335);
    assert.equal(loaded.items.every((line) => line.itemId === null), true);
    for (let i = 0; i < 8; i++) assert.equal(loaded.items[i].extraDesc, input.items[i].extraDesc);
    await call(run, "quotes.saveQuotation", { ...input, id: saved.id, terms: "", validUntil: "2027-01-10", quotation: { ...input.quotation, pdfLetterhead: true, subject: "Edited subject" } });
    const updated = await call(run, "quotes.getQuotation", { id: saved.id }, "GET");
    assert.equal(updated.terms, "", "optional payment terms remain blank after save/reload");
    assert.equal(updated.validUntil, "2027-01-10"); assert.equal(updated.quotation.subject, "Edited subject"); assert.equal(updated.quotation.pdfLetterhead, true);
    const printed = await call(run, "sales.getPrintDoc", { kind: "quotation", id: saved.id }, "GET");
    assert.equal(printed.doc.validUntil, updated.validUntil); assert.deepEqual(printed.doc.quotation, updated.quotation);
    assert.equal(printed.doc.items[0].vatRate, 5);
    const model = quotationExportModel(printed.settings, toSheet("quotation", printed.doc));
    assert.equal(model.totals.at(-1).value, 76335);
    assert.equal(JSON.stringify(model).includes(input.notes), false);
    const converted = await call(run, "quotes.convertQuotation", { id: saved.id });
    const rows = await booksQuery("select * from proforma_items where proforma_id=$1 order by sort_order", [converted.id]);
    assert.equal(rows.length, 8);
    for (let i = 0; i < 8; i++) {
      assert.equal(rows[i].item_id, null); assert.equal(rows[i].extra_desc, input.items[i].extraDesc);
      assert.equal(Number(rows[i].unit_price), input.items[i].unitPrice); assert.equal(Number(rows[i].quantity), 1);
      assert.equal(rows[i].unit_label, input.items[i].unitCode);
    }
    assert.deepEqual(await counts(), before);
  });
});

test("Fix 327: legacy Standard default, nullable schema repair, validation and audit rollback", async () => {
  await withBooks(async (run) => {
    await customer();
    const base = fixture(); delete base.quotation;
    const saved = await call(run, "quotes.saveQuotation", base);
    const loaded = await call(run, "quotes.getQuotation", { id: saved.id }, "GET");
    assert.equal(loaded.quotation.layoutMode, "standard"); assert.equal(loaded.quotation.subject, "");
    const n = Number((await booksQuery("select count(*) n from quotations"))[0].n);
    for (const quotation of [{ layoutMode: "bogus" }, { layoutMode: "professional", subject: "x".repeat(501) }]) {
      assert.equal((await run("quotes.saveQuotation", { ...fixture(), quotation })).ok, false);
    }
    assert.equal(Number((await booksQuery("select count(*) n from quotations"))[0].n), n);
    await booksQuery("alter table audit_logs add constraint reject_quote_audit check(action <> 'ADD_QUOTATION') not valid");
    assert.equal((await run("quotes.saveQuotation", fixture())).ok, false);
    assert.equal(Number((await booksQuery("select count(*) n from quotations"))[0].n), n);
    await booksQuery("alter table audit_logs drop constraint reject_quote_audit");
    for (const field of ["layout_mode", "subject", "site_location", "introduction", "scope_notes", "delivery_terms", "warranty_terms", "exclusions", "additional_terms", "pdf_letterhead", "tax_summary"]) await booksQuery(`alter table quotations drop column ${field}`);
    await ensureLedgerSchema({ query: booksQuery }); await ensureLedgerSchema({ query: booksQuery });
    const rows = await booksQuery("select column_name,is_nullable from information_schema.columns where table_name='quotations'");
    for (const field of ["layout_mode", "subject", "pdf_letterhead", "tax_summary"]) assert.equal(rows.find((r) => r.column_name === field).is_nullable, "YES");
    assert.equal((await call(run, "quotes.getQuotation", { id: saved.id }, "GET")).quotation.layoutMode, "standard");
  });
});

test("Fix 327: configured alternate rate stays authoritative and quotation permissions protect read, export and save", async () => {
  await withBooks(async (run) => {
    await customer();
    await booksQuery("insert into tax_rates(id,name,rate,type,is_default,is_active) values('alt','Configured tax 12%',12,'Other',false,true)");
    const saved = await call(run, "quotes.saveQuotation", { ...fixture(), taxRateId: "alt" });
    const printed = await call(run, "sales.getPrintDoc", { kind: "quotation", id: saved.id }, "GET");
    assert.equal(printed.doc.vatAmount, 8724); assert.equal(printed.doc.totalAmount, 81424);
    assert.equal(printed.doc.items[0].vatRate, 12);
    assert.equal(printed.doc.taxLines[0].label, "Configured tax 12%");
    await booksQuery("update quotations set tax_summary=null where id=$1", [saved.id]);
    assert.equal((await call(run, "sales.getPrintDoc", { kind: "quotation", id: saved.id }, "GET")).doc.taxLines[0].label, "Configured tax 12%", "legacy summary falls back to the configured rate name");
    await booksQuery("update staff_users set role='VIEWER',permissions=$1 where user_id='check-admin'", [JSON.stringify({quotations:{view:true,edit:false}})]);
    assert.equal((await run("sales.getPrintDoc", {kind:"quotation",id:saved.id,draft:false}, "GET")).ok, true, "view-only users may fetch final output");
    assert.equal((await run("sales.getPrintDoc", {kind:"quotation",id:saved.id,draft:true}, "GET")).ok, false, "view-only users cannot fetch incomplete output");
    // A quotation-only operator does not need permission to create inventory.
    const quoteOnly = { quotations: { view: true, add: true, edit: true, delete: false }, inventory: { view: false, add: false, edit: false, delete: false } };
    await booksQuery("update staff_users set role='VIEWER',permissions=$1 where user_id='check-admin'", [JSON.stringify(quoteOnly)]);
    assert.equal((await run("quotes.saveQuotation", fixture())).ok, true);
    await booksQuery("update staff_users set permissions=$1 where user_id='check-admin'", [JSON.stringify({ quotations: { view: false, add: false, edit: false, delete: false } })]);
    assert.equal((await run("quotes.getQuotation", { id: saved.id }, "GET")).ok, false);
    assert.equal((await run("sales.getPrintDoc", { kind: "quotation", id: saved.id }, "GET")).ok, false);
    assert.equal((await run("quotes.saveQuotation", { ...fixture(), id: saved.id })).ok, false);
  });
});

function exportFixture(count = 8) {
  const source = fixture();
  return quotationExportModel({ company_name: "PRIVATE ISSUER HEADER", address: "PRIVATE ISSUER ADDRESS", phone: "001", email: "issuer@example.invalid", vat_trn: "ISSUER-TAX", logo_url: "", currency: "AED", currency_decimals: 2, tax_regime: "AE", invoice_print_opts: "{}" }, {
    no: "QT-TEST", date: source.quotationDate, validUntil: source.validUntil, preparedBy: source.salesPerson, customerName: "Synthetic customer", customerAddress: "Body address", customerTrn: "CUSTOMER-TAX", quotation: source.quotation, notes: source.notes,
    subtotal: 72700, discount: 0, vatAmount: 3635, totalAmount: 76335, taxLines: [{ label: "Configured tax 5%", amount: 3635 }], terms: source.terms,
    items: Array.from({length: count}, (_,i) => ({ ...source.items[i % 8], unit: "NOS", vatRate: 5, vatAmount: 900, amount: source.items[i % 8].unitPrice })),
  });
}

test("Fix 327: native Word and Excel contain saved amounts, literal Unicode text, editable lines and no issuer header/footer or notes", async () => {
  const model = exportFixture();
  model.lines[0].description = '=HYPERLINK("https://invalid.test","literal")';
  model.lines[0].extraDesc += "\n<literal & safe>";
  const word = await quotationDocx(model);
  const zip = await JSZip.loadAsync(word);
  assert.equal(Object.keys(zip.files).some((name) => /word\/(header|footer)\d/.test(name)), false);
  const xml = await zip.file("word/document.xml").async("string");
  for (const text of ["76,335.00", "72,700.00", "3,635.00", "مضخة مياه"]) assert.ok(xml.includes(text), text);
  assert.ok(xml.includes("w:tblHeader")); assert.ok(xml.includes("w:tbl")); assert.ok(xml.includes("&lt;literal &amp; safe&gt;"));
  for (const secret of ["PRIVATE ISSUER", "ISSUER-TAX", "PRIVATE DO NOT EXPORT"]) assert.equal(xml.includes(secret), false);
  const bytes = await quotationXlsx(model);
  const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(bytes));
  assert.deepEqual(book.worksheets.map((sheet) => sheet.name), ["Quotation", "Items"]);
  const items = book.getWorksheet("Items");
  assert.equal(items.getCell("B2").value, model.lines[0].description);
  assert.equal(items.getCell("B2").type, ExcelJS.ValueType.String);
  assert.equal(items.getCell("C2").value, model.lines[0].extraDesc);
  assert.equal(items.getCell("F2").value, 18000);
  const allCells = [];
  book.eachSheet((sheet) => { assert.equal(sheet.headerFooter?.oddHeader || "", ""); assert.equal(sheet.headerFooter?.oddFooter || "", ""); sheet.eachRow((row) => row.eachCell((cell) => allCells.push(cell.value))); });
  assert.ok(allCells.includes(76335)); assert.ok(allCells.includes(3635));
  for (const secret of ["PRIVATE ISSUER", "ISSUER-TAX", "PRIVATE DO NOT EXPORT"]) assert.equal(JSON.stringify(allCells).includes(secret), false);
  assert.equal(book.getWorksheet("Quotation").pageSetup.paperSize, 9);
});

test("Fix 327: long text and 40 items paginate without lost fragments and totals appear only on final page", async () => {
  const model = exportFixture(40);
  model.details.introduction = "Long paragraph \n".repeat(100);
  model.lines[0].extraDesc = "Specification±مياه ".repeat(400);
  model.terms[0].text = "Long contractual text\n".repeat(100);
  const pages = quotationPages(model);
  assert.ok(pages.length > 3);
  assert.equal(pages.filter((p) => p.blocks.some((b) => b.kind === "totals")).length, 1);
  assert.ok(pages.at(-1).blocks.some((b) => b.kind === "totals"));
  assert.ok(pages.every((p) => p.usedMm <= 218));
  for (let i = 0; i < model.lines.length; i++) {
    const fragments = pages.flatMap((p) => p.blocks).filter((b) => b.kind === "item" && b.index === i);
    assert.deepEqual(fragments.flatMap((b) => b.lines), quotationWrap([model.lines[i].description, model.lines[i].extraDesc].filter(Boolean).join("\n"), 91));
    assert.equal(fragments.filter((b) => b.first).length, 1);
  }
  const word = await JSZip.loadAsync(await quotationDocx(model));
  assert.ok((await word.file("word/document.xml").async("string")).includes("Pump / service 8"));
  const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(await quotationXlsx(model)));
  assert.equal(book.getWorksheet("Items").rowCount, 41);
  const quotationSheet = book.getWorksheet("Quotation");
  assert.ok(quotationSheet.rowCount > 40, "long descriptions are distributed over native rows");
  assert.ok(quotationSheet.getRows(1, quotationSheet.rowCount).every((row) => (row.height || 0) <= 409), "Excel never clips a row at its height limit");
  assert.equal(book.getWorksheet("Items").getCell("C2").value, model.lines[0].extraDesc);
});

test("Fix 327: field validation, filename safety and currency decimals are explicit", () => {
  assert.throws(() => validateQuotationDetails({ layoutMode: "image" }), /Standard or Professional/);
  assert.equal(quotationDetails().layoutMode, "standard");
  assert.equal(quotationFilename("../QT:1", "Customer/<>\n", "docx").includes("/"), false);
  const model = exportFixture();
  const other = quotationExportModel({ currency: "OMR", currency_decimals: 3, tax_regime: "AE", invoice_print_opts: "{}" }, { no: "Q1", date: "2026-11-15", customerName: "Test", subtotal: 1.234, discount: 0, vatAmount: 0, totalAmount: 1.234, items: [] });
  assert.equal(other.fmt(1.234), "1.234"); assert.equal(model.fmt(1.2), "1.20");
});

test("Fix 327: quotation narrative and tax snapshots survive backup/restore, and other books cannot read its identity", async () => {
  let savedId;
  await withBooks(async (run) => {
    await customer();
    const saved = await call(run, "quotes.saveQuotation", fixture()); savedId = saved.id;
    const sql = { query: booksQuery };
    const file = await exportBooksFrom(sql);
    const backupRow = file.tables.quotations.find((q) => q.id === saved.id);
    assert.equal(backupRow.layout_mode, "professional"); assert.equal(backupRow.subject, fixture().quotation.subject);
    assert.ok(backupRow.tax_summary.length);
    await booksQuery("update quotations set subject='Changed after backup' where id=$1", [saved.id]);
    await restoreBooksTables(sql, file);
    const restored = await call(run, "quotes.getQuotation", { id: saved.id }, "GET");
    assert.equal(restored.quotation.subject, fixture().quotation.subject);
    assert.equal(restored.items[0].extraDesc, fixture().items[0].extraDesc);
  });
  await withBooks(async (run) => {
    await customer();
    assert.equal((await run("quotes.getQuotation", { id: savedId }, "GET")).ok, false);
    assert.equal((await run("sales.getPrintDoc", { kind: "quotation", id: savedId }, "GET")).ok, false);
  });
});

test("Fix 327: a component-tax company's quotation exports the saved component totals", async () => {
  await withBooks(async (run) => {
    await customer();
    await booksQuery("insert into places_of_supply(id,name,code,is_active,is_default) values('check-state','Check state','27',true,true)");
    await booksQuery("insert into tax_rates(id,name,rate,type,is_default,is_active) values('check-gst18','Configured GST 18%',18,'Other',false,true)");
    const saved = await call(run, "quotes.saveQuotation", { ...fixture(), taxRateId: "check-gst18", placeOfSupplyId: "check-state" });
    const printed = await call(run, "sales.getPrintDoc", { kind: "quotation", id: saved.id }, "GET");
    assert.equal(printed.doc.vatAmount, 13086); assert.equal(printed.doc.totalAmount, 85786);
    assert.deepEqual(printed.doc.taxLines, [{ label: "CGST", amount: 6543 }, { label: "SGST", amount: 6543 }]);
    const model = quotationExportModel(printed.settings, toSheet("quotation", printed.doc));
    assert.equal(model.currency, "INR"); assert.equal(model.customer.taxIdLabel, "GSTIN");
    assert.deepEqual(model.totals.filter((t) => ["CGST", "SGST"].includes(t.label)).map((t) => t.value), [6543, 6543]);
  }, "IN");
});

test("Fix 381: linked quotation names accompany saved descriptions in every export without rewriting the quotation", async () => {
  await withBooks(async run => {
    await customer();
    await booksQuery("insert into items(id,code,name,sales_description,unit,is_service) values('clack','CL-1','Clack Head For Softener System','USA','NOS',true)");
    const before = await counts();
    const input = { ...fixture(), validUntil: null, items: [
      { itemId: 'clack', description: 'USA', extraDesc: 'Complete with fittings', quantity: 1, unitCode: 'NOS', unitPrice: 6000 },
      { description: 'Grundfos Pump CM10-3 2.2Kw', quantity: 1, unitCode: 'CAN', unitPrice: 4500 },
    ] };
    const saved = await call(run, 'quotes.saveQuotation', input);
    const loaded = await call(run, 'quotes.getQuotation', { id: saved.id }, 'GET');
    assert.equal(loaded.items[0].description, 'USA', 'saved customer wording remains editable and unchanged');
    const print = await call(run, 'sales.getPrintDoc', { kind: 'quotation', id: saved.id }, 'GET');
    assert.equal(print.doc.items[0].itemName, 'Clack Head For Softener System');
    const sheet = toSheet('quotation', print.doc), model = quotationExportModel(print.settings, sheet);
    assert.equal(sheet.items[0].description, 'Clack Head For Softener System');
    assert.equal(sheet.items[0].extraDesc, 'USA\nComplete with fittings');
    assert.equal(sheet.items[1].description, 'Grundfos Pump CM10-3 2.2Kw');
    assert.equal(model.draft, true); assert.ok(model.warnings.includes('Validity not entered'));
    assert.equal(model.totals.at(-1).value, 11025);
    const zip = await JSZip.loadAsync(await quotationDocx(model)), xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, />QUOTATION</); assert.doesNotMatch(xml, /DRAFT/);
    for (const text of ['Clack Head For Softener System', 'USA', 'Complete with fittings', '11,025.00']) assert.ok(xml.includes(text), text);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(await quotationXlsx(model));
    assert.equal(book.getWorksheet('Quotation').getCell('A1').value, 'QUOTATION');
    assert.equal(book.getWorksheet('Items').getCell('B2').value, 'Clack Head For Softener System');
    assert.equal(book.getWorksheet('Items').getCell('C2').value, 'USA\nComplete with fittings');
    assert.equal(toSheet('quotation', {items:[{itemName:'Same name',description:'same name',extraDesc:'Specifications'}]}).items[0].extraDesc, 'Specifications', 'equivalent item name is not repeated');
    assert.equal(toSheet('quotation', {items:[{description:'Archived item wording',extraDesc:'Kept'}]}).items[0].description, 'Archived item wording', 'missing/deleted inventory names retain saved wording');
    assert.equal(toSheet('invoice', {items:[{itemName:'Inventory name',description:'Invoice wording'}]}).items[0].description, 'Invoice wording', 'other document kinds are unchanged');
    assert.equal(print.doc.items[0].description, 'USA', 'print normalization does not mutate saved input');
    assert.deepEqual(await counts(), before);
  });
});

test("Fix 381: review findings are advisory and dates, light Excel headers, tax labels and optional Office marks are consistent", async () => {
  const input={customerId:'',validUntil:'2026-01-01',total:0,quotation:quotationDetails({layoutMode:'professional'}),items:[{description:'Pump',unitCode:''}]};
  const before=JSON.stringify(input), findings=quotationReview(input,'2026-11-19');
  for(const text of ['customer','expired','prices','units'])assert.ok(findings.some(f=>f.toLowerCase().includes(text)),text);
  assert.equal(JSON.stringify(input),before,'review never mutates fields or saves anything');
  assert.deepEqual(quotationReview({...input,customerId:'c',validUntil:'2027-01-01',total:100,quotation:quotationDetails({layoutMode:'professional'}),items:[{description:'Pump',unitCode:'CAN'}]},'2026-11-19'),[],'unusual units are reviewed by the user, never auto-rewritten');
  assert.deepEqual(quotationTaxLines('[{"label":"Custom output 12%","amount":12}]',12,'Other'),[{label:'Custom output 12%',amount:12}]);
  assert.deepEqual(quotationTaxLines('bad',12,'Configured 12%'),[{label:'Configured 12%',amount:12}]);
  const m=exportFixture(1), png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=';
  m.signature={company:true,customer:true,companyText:'Authorized signature',customerText:'Customer signature',image:png,stamp:png};
  assert.equal(m.dateText,'15/11/2026');assert.equal(m.validUntilText,'15/12/2026');
  for(const on of [false,true]){
    m.details.pdfOptions.officeImages=on;
    const word=await JSZip.loadAsync(await quotationDocx(m)),xml=await word.file('word/document.xml').async('string');
    assert.match(xml,/15\/11\/2026/);assert.match(xml,/15\/12\/2026/);assert.equal(Object.keys(word.files).some(f=>/^word\/media\/.+\.(png|jpg)$/.test(f)),on);
    assert.equal(Object.keys(word.files).some(f=>/^word\/(header|footer)/.test(f)),false);
    const book=new ExcelJS.Workbook();await book.xlsx.load(await quotationXlsx(m));const ws=book.getWorksheet('Quotation');
    assert.match(ws.getCell('A2').value,/15\/11\/2026/);const head=ws.getRows(1,ws.rowCount).find(row=>row.getCell(1).value==='No.');
    assert.equal(head.getCell(1).fill.fgColor.argb,'FFE8F3F3');assert.equal(head.getCell(1).font.color.argb,'FF25323D');
    assert.equal(ws.getImages().length,on?2:0);assert.equal(ws.headerFooter?.oddHeader||'','');
    assert.equal(book.getWorksheet('Items').getCell('F2').value,m.lines[0].unitPrice);
  }
  m.signature.image='data:image/svg+xml,invalid';m.details.pdfOptions.officeImages=true;
  await assert.rejects(()=>quotationDocx(m),/PNG\/JPEG/);await assert.rejects(()=>quotationXlsx(m),/PNG\/JPEG/);
  m.details.pdfOptions.officeImages=false;await quotationDocx(m);
  assert.equal(quotationDetails({layoutMode:'professional'}).pdfOptions.officeImages,false);
  assert.equal(validateQuotationDetails({layoutMode:'professional',pdfOptions:{officeImages:true}}).pdfOptions.officeImages,true);
  assert.throws(()=>validateQuotationDetails({layoutMode:'professional',pdfOptions:{officeImages:'false'}}),/Office signature/);
});

test("Party searches and printed documents use both contact numbers and the full address", async () => {
  await withBooks(async run => {
    await customer();
    await booksQuery("alter table customers add column if not exists city text");
    await booksQuery("update customers set name='First Party',phone1='050 1111111',phone2='050 2222222',city='Ajman',address='Warehouse 24' where id='c1'");
    await booksQuery("insert into customers(id,customer_code,name,phone1,city,address) values('c2','C2','Second Party','050 3333333','Ajman','Long Road'),('c3','C3','Third Party','050 4444444','Dubai','Other Road')");
    await booksQuery("insert into suppliers(id,supplier_code,name,phone,mobile,city,address) values('s1','S1','Supplier One','06 1111111','055 1111111','Ajman','Store 17'),('s2','S2','Supplier Two','','055 2222222','Dubai','Store 22')");
    await call(run, "masters.saveSupplier", { id: "s1", name: "Supplier One", phone: "06 1111111", phone2: "06 9999999", mobile: "055 1111111", city: "Ajman", address: "Store 17" });
    const customers=await call(run,'masters.listCustomers',{q:'aJmAn'},'GET');assert.deepEqual(customers.map(c=>c.id).sort(),['c1','c2']);
    assert.equal((await call(run,'masters.listCustomers',{q:'Warehouse 24'},'GET'))[0].id,'c1');
    assert.deepEqual((await call(run,'masters.listSuppliers',{q:'Ajman'},'GET')).map(s=>s.id),['s1']);
    assert.equal((await call(run,'masters.listSuppliers',{q:'Store 17'},'GET'))[0].mobile,'055 1111111');
    const q=await call(run,'quotes.saveQuotation',{...fixture(),quotationNo:'CONTACT-Q',items:[fixture().items[0]]});
    await booksQuery("insert into invoices(id,invoice_no,customer_id) values('ci','CONTACT-I','c1')");
    await booksQuery("insert into proformas(id,proforma_no,customer_id) values('cp','CONTACT-P','c1')");
    await booksQuery("insert into purchase_orders(id,po_no,supplier_id) values('co','CONTACT-PO','s1')");
    await booksQuery("insert into purchases(id,purchase_no,supplier_id,supplier_inv_no) values('cb','CONTACT-B','s1','SUP-CONTACT-B')");
    await booksQuery("insert into receipts(id,receipt_no,customer_id,invoice_id,payment_method,pdc_status) values('cr','CONTACT-R','c1','ci','PDC','PENDING')");
    await booksQuery("insert into vendor_payments(id,payment_no,supplier_id,purchase_id,payment_method,pdc_status) values('cv','CONTACT-V','s1','cb','PDC','PENDING')");
    await booksQuery("insert into credit_notes(id,credit_note_no,customer_id,invoice_id) values('cc','CONTACT-CN','c1','ci')");
    await booksQuery("insert into debit_notes(id,debit_note_no,supplier_id,purchase_id) values('cd','CONTACT-DN','s1','cb')");
    await booksQuery("insert into delivery_notes(id,do_no,customer_id,invoice_id) values('cl','CONTACT-DO','c1','ci')");
    const customerPhone2 = "050 2222222";
    const vendorPhone2 = "06 9999999";
    for (const [action, id, phone2] of [
      ["masters.listCustomers", "c1", customerPhone2], ["masters.listSuppliers", "s1", vendorPhone2],
      ["sales.listInvoices", "ci", customerPhone2], ["purchases.listPurchases", "cb", vendorPhone2],
      ["sales.listReceipts", "cr", customerPhone2], ["purchases.listVendorPayments", "cv", vendorPhone2],
      ["sales.listCreditNotes", "cc", customerPhone2], ["purchases.listDebitNotes", "cd", vendorPhone2],
      ["delivery.listDeliveryNotes", "cl", customerPhone2], ["purchases.listPurchaseOrders", "co", vendorPhone2],
      ["sales.listProformas", "cp", customerPhone2], ["quotes.listQuotations", q.id, customerPhone2],
    ]) {
      const rows = await call(run, action, { q: phone2 }, "GET");
      assert.deepEqual(rows.map((row) => row.id), [id], action);
    }
    for (const [kind, id, phone2] of [["receivable", "cr", customerPhone2], ["payable", "cv", vendorPhone2]]) {
      const result = await call(run, "pdc.listPdc", { kind, view: "pending", q: phone2 }, "GET");
      assert.deepEqual(result.rows.map((row) => row.id), [id], kind);
    }
    const printCases = [
      ["invoice", "ci", "Warehouse 24, Ajman", "050 1111111, 050 2222222"],
      ["proforma", "cp", "Warehouse 24, Ajman", "050 1111111 / 050 2222222"],
      ["quotation", q.id, "Warehouse 24, Ajman", "050 1111111 / 050 2222222"],
      ["purchase-order", "co", "Store 17, Ajman", "055 1111111 / 06 1111111 / 06 9999999"],
      ["purchase", "cb", "Store 17, Ajman", "055 1111111, 06 1111111, 06 9999999"],
    ];
    for (const [kind, id, address, phones] of printCases) {
      const printed=await call(run,'sales.getPrintDoc',{kind,id},'GET'),sheet=toSheet(kind,printed.doc);
      assert.equal(sheet.customerAddress, address, kind);
      assert.equal(sheet.customerPhone, phones, kind);
      if(kind==='quotation'){
        const model=quotationExportModel(printed.settings,sheet),zip=await JSZip.loadAsync(await quotationDocx(model)),xml=await zip.file('word/document.xml').async('string');
        assert.match(xml,/Warehouse 24, Ajman/);assert.match(xml,/050 1111111 \/ 050 2222222/);
        const book=new ExcelJS.Workbook();await book.xlsx.load(await quotationXlsx(model));const values=[];book.getWorksheet('Quotation').eachRow(row=>row.eachCell(cell=>values.push(cell.value)));assert.ok(values.includes('Warehouse 24, Ajman'));assert.ok(values.includes('050 1111111 / 050 2222222'));
      }
    }
    await booksQuery("update customers set address='Warehouse 24, AJMAN' where id='c1'");
    assert.equal((await call(run,'sales.getPrintDoc',{kind:'invoice',id:'ci'},'GET')).doc.customerAddress,'Warehouse 24, AJMAN','city is not duplicated');
    await booksQuery("alter table customers drop column city");
    assert.equal((await call(run,'masters.listCustomers',{q:'Warehouse 24'},'GET'))[0].id,'c1','older books with no city column remain searchable');
    assert.equal((await call(run,'sales.getPrintDoc',{kind:'invoice',id:'ci'},'GET')).doc.customerAddress,'Warehouse 24, AJMAN','old books retain full address without a city field');
  });
});
