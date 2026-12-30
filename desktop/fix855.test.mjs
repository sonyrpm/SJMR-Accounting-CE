import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { hashPassword } from "../src/lib/password.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix855-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix855-"));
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
const facts = async (run, data, who) => { const r = await run("sale-facts.saleFacts", data, "GET", who); assert.equal(r.ok, true, JSON.stringify(r)); return r.value; };
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

test("Fix 855: the customer row and the line facts of a sales form", () => withBooks(async (run) => {
  await booksQuery("insert into customers(id,customer_code,name,balance,credit_limit) values('c1','C1','Alpha',330,1000),('c2','C2','Beta',0,null)");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,is_service,item_kind) values('i1','I1','Filter','NOS',35,false,'INVENTORY'),('i2','I2','Service visit','NOS',0,true,'SERVICE')");
  const inv = (id, customer, date, due, balance, status) => booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,due_date,total_amount,balance,status) values($1,$1,$2,$3,$4,$5,$5,$6)", [id, customer, date, due, balance, status]);
  await inv("OLD", "c1", day(60), day(30), 100, "UNPAID"); await inv("NEW", "c1", day(5), day(-25), 200, "UNPAID"); await inv("PART", "c1", day(10), day(2), 30, "PARTIALLY PAID");
  await inv("GONE", "c1", day(1), day(1), 999, "CANCELLED"); await inv("OTHER", "c2", day(90), day(90), 77, "UNPAID");
  const line = (id, invoice, price, factor = 1) => booksQuery("insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,unit_label,unit_factor) values($1,$2,'i1','Filter',1,$3,$3,'NOS',$4)", [id, invoice, price, factor]);
  await line("l1", "OLD", 40); await line("l2", "NEW", 45); await line("l3", "GONE", 99); await line("l4", "OTHER", 12);
  const f = await facts(run, { partyId: "c1", itemIds: ["i1", "i2", "none"] });
  assert.deepEqual(f.party, { balance: 330, limit: 1000, overdue: 130, overdueCount: 2, oldestDays: 30, cheques: 0, rule: "SHOW" });
  assert.equal(f.items.i1.stock, 35); assert.equal(f.items.i1.kind, ""); assert.equal(f.items.i1.last.price, 45, "the latest live invoice of this customer"); assert.equal(f.items.i1.last.date, day(5));
  assert.equal(f.items.i2.kind, "Service"); assert.equal(f.items.i2.last, null); assert.equal(f.items.none, undefined);
  assert.equal((await facts(run, { partyId: "c2", itemIds: ["i1"] })).party.limit, null);
  assert.equal((await facts(run, { itemIds: ["i1"] })).items.i1.last, null, "no customer yet: only the stock");
  // the two company switches
  await booksQuery("update settings set sale_customer_row=false where id='company'");
  let off = await facts(run, { partyId: "c1", itemIds: ["i1"] }); assert.equal(off.party, null); assert.equal(off.items.i1.stock, 35);
  await booksQuery("update settings set sale_customer_row=true, sale_line_facts=false where id='company'");
  off = await facts(run, { partyId: "c1", itemIds: ["i1"] }); assert.equal(off.party.balance, 330); assert.deepEqual(off.items, {});
  const saved = await run("masters.saveSettings", { sale_customer_row: false, sale_line_facts: true });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const [row] = await booksQuery("select sale_customer_row a, sale_line_facts b from settings where id='company'"); assert.deepEqual(row, { a: false, b: true });
}));

test("Fix 855: the vendor row and the last purchase price of a purchase order", () => withBooks(async (run) => {
  await booksQuery("insert into suppliers(id,supplier_code,name,balance) values('v1','V1','Vendor',500)");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,item_kind) values('i1','I1','Filter','NOS',3,'INVENTORY')");
  await booksQuery("insert into purchases(id,purchase_no,supplier_inv_no,supplier_id,purchase_date,due_date,total_amount,balance,status) values('p1','p1','B1','v1',$1,$1,500,500,'UNPAID')", [day(12)]);
  await booksQuery("insert into purchase_items(id,purchase_id,item_id,description,quantity,unit_price,amount) values('pl','p1','i1','Filter',1,8.5,8.5)");
  const f = await facts(run, { side: "purchase", partyId: "v1", itemIds: ["i1"] });
  assert.deepEqual(f.party, { balance: 500, limit: null, overdue: 500, overdueCount: 1, oldestDays: 12 });
  assert.equal(f.items.i1.last.price, 8.5);
  assert.equal((await facts(run, { partyId: "v1", itemIds: ["i1"] })).party, null, "a vendor id is not a customer");
}));

test("Fix 855: a user sees only what the rights allow", () => withBooks(async (run) => {
  await booksQuery("insert into customers(id,customer_code,name,balance,credit_limit) values('c1','C1','Alpha',330,1000)");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,item_kind) values('i1','I1','Filter','NOS',35,'INVENTORY')");
  await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status) values('A','A','c1',$1,330,330,'UNPAID')", [day(3)]);
  await booksQuery("insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount) values('l','A','i1','Filter',1,45,45)");
  const as = async (permissions) => { await booksQuery("update staff_users set role='SALES', permissions=$1 where id='staff'", [JSON.stringify(permissions)]); return run("sale-facts.saleFacts", { partyId: "c1", itemIds: ["i1"] }, "GET"); };
  const view = { view: true }, none = { view: false };
  let r = await as({ quotations: view, invoices: none, customers: view, partyLists: none });
  assert.equal(r.value.party, null, "without the balance tick no balance"); assert.equal(r.value.items.i1.last, null, "without invoices no last price"); assert.equal(r.value.items.i1.stock, 35);
  r = await as({ quotations: view, invoices: view, customers: none, partyLists: view }); assert.equal(r.value.party, null); assert.equal(r.value.items.i1.last.price, 45);
  r = await as({ quotations: view, invoices: view, customers: view, partyLists: view }); assert.equal(r.value.party.balance, 330);
  r = await as({ quotations: none, invoices: none, proformas: none, creditNotes: none, customers: view, partyLists: view }); assert.notEqual(r.ok, true); assert.match(JSON.stringify(r), /permission/i);
}));

test("Fix 855: a proforma is free again when its invoice is deleted; another proforma is not touched", () => withBooks(async (run) => {
  const call = async (name, data) => { const r = await run(name, data); assert.equal(r.ok, true, JSON.stringify(r)); return r.value; };
  await booksQuery("alter table settings add column if not exists hi_sec_pin text");
  await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]);
  await booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Customer','Address')");
  const items = [{ id: "l1", itemId: null, description: "Pump", extraDesc: "Model A", quantity: 1, unitCode: "NOS", unitPrice: 100, amount: 100, vatAmount: 5 }];
  const make = async () => (await call("quotes.convertQuotation", { id: (await call("quotes.saveQuotation", { quotationDate: "2026-11-15", validUntil: "2026-12-15", customerId: "c1", terms: "", salesPerson: "", notes: "", discount: 0, items })).id })).id;
  const invoice = (proformaId) => call("sales.saveInvoice", { invoiceDate: "2026-12-22", customerId: "c1", terms: "AS AGREED", paymentTerms: "AS AGREED", salesPerson: "", notes: "", discount: 0, paymentMethod: "CREDIT", vatKind: "STANDARD", subtotal: 100, vatAmount: 5, totalAmount: 105, items, proformaId });
  const state = async (id) => (await booksQuery("select status, converted_to_invoice_id as inv from proformas where id = $1", [id]))[0];
  const [a, b] = [await make(), await make()];
  const other = await invoice(b), inv = await invoice(a);
  assert.deepEqual(await state(a), { status: "CONVERTED", inv: inv.id });
  await call("sales.deleteInvoice", { id: inv.id, hiSecPin: "5555" });
  assert.deepEqual(await state(a), { status: "ISSUED", inv: null });
  assert.deepEqual(await state(b), { status: "CONVERTED", inv: other.id });
  const again = await invoice(a);
  assert.equal((await state(a)).inv, again.id);
}));
