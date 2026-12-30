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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix941-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix941-"));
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
    // the chart of accounts, tax rates and places of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts"), sql = booksSql();
    await auth.seedCoa(sql); await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(sql); await auth.applyNewCompanyDefaults(sql);
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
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


const booksSql = () => { const sql = (t, ...v) => booksQuery(Array.isArray(t) ? t.reduce((a, x, i) => a + x + (i < v.length ? `$${i + 1}` : ""), "") : t, v); sql.query = (t, p = []) => booksQuery(t, p); return sql; };

const PLACE = "(select id from places_of_supply where name ilike 'Fujairah%' limit 1)";
async function seed() {
  await booksQuery(`insert into customers(id,customer_code,name,phone1,email,city,address,trn,place_of_supply_id,party_details,notes) values
    ('c1','C001','Falaj Works','+971 50 123 4567','falaj@example.test','Dibba 100% North','Shed 14, Harbour Road','100222333400003',${PLACE},'{"contact_person":"Rashid Omar","po_box":"7788","legal_name":""}','slow payer'),
    ('c2','C002','Hills Trading','04 111 2222','hills@example.test','Dubai','Al Quoz 3',null,null,null,null)`);
  await booksQuery(`insert into suppliers(id,supplier_code,name,phone,phone2,mobile,email,city,address,trn,place_of_supply_id,party_details) values
    ('s1','S001','Pump House','06-555-1234',null,'0501234567','pump@example.test','Dibba 100% North','Shed 20, Harbour Road','100999888700003',${PLACE},'{"contact_person":"Rashid Omar"}'),
    ('s2','S002','Other Supply',null,null,null,null,'Dubai','Al Quoz 5',null,null,'not json')`);
  for (const [n, c, s, day, amount] of [["1", "c1", "s1", "2026-12-28", 1050], ["2", "c2", "s2", "2026-11-05", 90.5]]) {
    await booksQuery("insert into quotations(id,quotation_no,quotation_date,customer_id,total_amount,status,notes) values($1,$2,$3,$4,$5,'OPEN',$6)", ["q" + n, "QT-" + n, day, c, amount, "quote note " + n]);
    await booksQuery("insert into proformas(id,proforma_no,proforma_date,customer_id,quotation_id,total_amount,status) values($1,$2,$3,$4,$5,$6,'OPEN')", ["p" + n, "PF-" + n, day, c, "q" + n, amount]);
    await booksQuery("insert into invoices(id,invoice_no,invoice_date,customer_id,total_amount,balance,status,notes) values($1,$2,$3,$4,$5,$5,'UNPAID',$6)", ["i" + n, "INV-" + n, day, c, amount, "gate pass " + n]);
    await booksQuery("insert into delivery_notes(id,do_no,do_date,customer_id,invoice_id) values($1,$2,$3,$4,$5)", ["d" + n, "DO-" + n, day, c, "i" + n]);
    await booksQuery("insert into receipts(id,receipt_no,receipt_date,customer_id,amount,payment_method,cheque_no,cheque_date,cash_account,pdc_status) values($1,$2,$3,$4,$5,'PDC',$6,$3,'1100','PENDING')", ["r" + n, "RV-" + n, day, c, amount, "77001" + n]);
    await booksQuery("insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,reason) values($1,$2,$3,$4,$5,$6,'returned goods')", ["cn" + n, "CN-" + n, day, c, "i" + n, amount]);
    await booksQuery("insert into purchase_orders(id,po_no,po_date,supplier_id,total_amount,status) values($1,$2,$3,$4,$5,'OPEN')", ["po" + n, "PO-" + n, day, s, amount]);
    await booksQuery("insert into purchases(id,purchase_no,supplier_inv_no,purchase_date,supplier_id,total_amount,balance,status) values($1,$2,$3,$4,$5,$6,$6,'UNPAID')", ["b" + n, "PUR-" + n, "BILL-" + n, day, s, amount]);
    await booksQuery("insert into purchase_items(id,purchase_id,description,quantity,unit_price,amount) values($1,$2,$3,1,1,1)", ["bi" + n, "b" + n, n === "1" ? "Membrane housing" : "Valve"]);
    await booksQuery("insert into vendor_payments(id,payment_no,payment_date,supplier_id,amount,payment_method,cheque_no,cheque_date,cash_account,pdc_status) values($1,$2,$3,$4,$5,'PDC',$6,$3,'1100','PENDING')", ["v" + n, "PV-" + n, day, s, amount, "88001" + n]);
    await booksQuery("insert into debit_notes(id,debit_note_no,debit_date,supplier_id,purchase_id,amount,reason) values($1,$2,$3,$4,$5,$6,'wrong size')", ["dn" + n, "DN-" + n, day, s, "b" + n, amount]);
  }
}

const SALES = [["sales.listInvoices", "i"], ["sales.listProformas", "p"], ["quotes.listQuotations", "q"], ["delivery.listDeliveryNotes", "d"], ["sales.listReceipts", "r"], ["sales.listCreditNotes", "cn"], ["pdc.listPdc", "r", { kind: "receivable" }]];
const BUYS = [["purchases.listPurchaseOrders", "po"], ["purchases.listPurchases", "b"], ["purchases.listVendorPayments", "v"], ["purchases.listDebitNotes", "dn"], ["pdc.listPdc", "v", { kind: "payable" }]];

test("Fix 941: every document list finds a document by the party's city, address, place, phone, tax number and contact, and by date and amount", async () => {
  await withBooks(async (run) => {
    await seed();
    const search = async (name, extra, q) => {
      const answer = await run(name, { q, ...(extra || {}) }, "GET");
      assert.equal(answer.ok, true, `${name} "${q}": ${JSON.stringify(answer).slice(0, 300)}`);
      return Array.isArray(answer.value) ? answer.value : answer.value.rows;
    };
    for (const [lists, phone, tax] of [[SALES, "0501234567", "100222333400003"], [BUYS, "065551234", "100999888700003"]]) {
      for (const [name, id, extra] of lists) {
        const all = await search(name, extra, "");
        assert.deepEqual(all.map((row) => row.id).sort(), [`${id}1`, `${id}2`], `${name} lists both`);
        assert.deepEqual(all.map((row) => row.found), [[], []], `${name}: nothing typed, nothing explained`);
        const one = async (q, label) => {
          const rows = await search(name, extra, q);
          assert.deepEqual(rows.map((row) => row.id), [`${id}1`], `${name}: "${q}"`);
          if (label) assert.ok(rows[0].found.some(([field]) => field === label), `${name}: "${q}" is found in ${label}, got ${JSON.stringify(rows[0].found)}`);
        };
        await one("dibba", "City");
        await one("100%", "City"); // a percent sign is a letter here, not a wildcard
        await one("harbour shed", "Address"); // every word, any order
        await one("dibba 28/12/2026"); // words from different fields
        await one("fujairah", "Emirate / state");
        await one("rashid omar", "Contact person");
        await one(tax, "Tax number");
        await one(phone, "Phone"); // typed without the country code or without the dashes
        await one("28/12/2026");
        await one("2026-12-28");
        if (id !== "d") { await one("1,050.00"); await one("1050"); }
        await one(lists === SALES ? "c001" : "s001", "Code");
        assert.deepEqual(await search(name, extra, "contact_person"), [], `${name}: the names of saved fields are not data`);
        assert.deepEqual(await search(name, extra, "dibba quoz"), [], `${name}: both words must match`);
        assert.deepEqual(await search(name, extra, "slow payer"), [], `${name}: a private note about the customer is not shown in documents`);
      }
    }
    assert.deepEqual((await search("sales.listInvoices", {}, "050 123 4567")).map((r) => r.id), ["i1"], "a phone number typed with spaces");
    assert.deepEqual((await search("sales.listInvoices", { show: "unpaid", today: "2026-12-28" }, "dibba")).map((r) => r.id), ["i1"], "search and filter together");
    assert.deepEqual(await search("sales.listInvoices", { customerId: "c2" }, "dibba"), [], "search inside one customer");
    assert.deepEqual((await search("purchases.listPurchases", { supplierId: "s1" }, "membrane")).map((r) => r.id), ["b1"], "bills are still found by item");
    assert.deepEqual((await search("purchases.listVendorPayments", { listSupplier: "s1" }, "88001")).map((r) => r.id), ["v1"], "cheque number");
    // Fix 942: invoices are found by what was sold, and the row names the item
    await booksQuery("insert into items(id,code,name,unit) values('it1','FY-20','FILTER YARN 20x4.5','NOS')");
    await booksQuery("insert into invoice_items(id,invoice_id,item_id,description,extra_desc,quantity,unit_price,amount) values('l1','i1','it1','Filter yarn',$1,1,1,1),('l2','i2',null,'Service visit',null,1,1,1)", ["\nBatch 12\nExp 2027"]);
    for (const q of ["filter yarn", "fy-20", "4.5", "batch 2027", "dibba yarn"]) {
      const rows = await search("sales.listInvoices", {}, q);
      assert.deepEqual(rows.map((r) => r.id), ["i1"], `invoice by item: ${q}`);
      assert.ok(rows[0].found.some(([label, text]) => label === "Item" && /FILTER YARN/.test(text)), JSON.stringify(rows[0].found));
    }
    assert.deepEqual((await search("sales.listInvoices", { customerId: "c2" }, "yarn")), []);
    assert.deepEqual((await search("purchases.listPurchases", {}, "membrane"))[0].found, [["Item", "Membrane housing"]]);
    assert.equal((await search("sales.listInvoices", {}, "gate"))[0].found[0][0], "Notes");
    assert.deepEqual((await search("pdc.listPdc", { kind: "receivable", bank: "1100", from: "2026-12-01" }, "dibba")).map((r) => r.id), ["r1"], "with the other cheque filters");
  });
});

test("Fix 941: a search stays quick with many documents and customers", async () => {
  await withBooks(async (run) => {
    await booksQuery("insert into customers(id,customer_code,name,phone1,city,address) select 'k'||g,'K'||g,'Customer '||g,'0501'||lpad(g::text,6,'0'),'Town '||(g%50),'Street '||g from generate_series(1,1500) g");
    await booksQuery("insert into invoices(id,invoice_no,invoice_date,customer_id,total_amount,balance,status) select 'n'||g,'N-'||g,date '2026-01-01'+(g%300),'k'||(g%1500+1),g,g,'UNPAID' from generate_series(1,20000) g");
    await booksQuery("insert into invoice_items(id,invoice_id,description,quantity,unit_price,amount) select 'x'||g,'n'||(g%20000+1),'Thing number '||g,1,1,1 from generate_series(1,60000) g");
    const started = performance.now();
    const answer = await run("sales.listInvoices", { q: "town 49 street" }, "GET");
    const ms = Math.round(performance.now() - started);
    console.log(`20,000 invoices, 1,500 customers, three words: ${ms} ms`);
    assert.equal(answer.ok, true); assert.equal(answer.value.length, 200);
    assert.ok(ms < 4000, `${ms} ms`);
  });
});
