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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix862-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix862-"));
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
    const { defaultsForRole, stringifyPermissions } = await import("../src/lib/permissions.ts");
    const sessions = {};
    const signIn = async (id, role, change) => {
      const rights = defaultsForRole(role);
      change?.(rights);
      if (id !== "check-admin") await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values($1,$1,$1,$1,$2,$3,true)", [id, role, stringifyPermissions(rights)]);
      sessions[id] = recordLogin({ user_id: id, username: id, name: id, role }, "127.0.0.1", "");
    };
    await signIn("check-admin", "ADMIN");
    const run = async (name, data, method = "POST", who = "check-admin") => {
      const body = { name, method, data, userId: who };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": sessions[who] }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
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
    await fn(run, signIn);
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


const NONE = { view: false, add: false, edit: false, delete: false };
const today = new Date().toISOString().slice(0, 10);
const seed = async () => {
  await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha')");
  await booksQuery("insert into suppliers(id,supplier_code,name) values('s1','S1','Beta')");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,unit_price,is_service,item_kind) values('i1','I1','Service visit','NOS',0,100,true,'SERVICE')");
};
const bill = (no, extra = {}) => ({
  supplierId: "s1", supplierInvNo: no, purchaseDate: today, vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, settleNow: true, paymentMethod: "CASH", cashAccount: "1002",
  items: [{ itemId: "i1", description: "Service visit", quantity: 1, unitPrice: 100, vatAmount: 5 }], ...extra,
});
const sale = (extra = {}) => ({
  customerId: "c1", invoiceDate: today, vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT",
  items: [{ itemId: "i1", description: "Service visit", quantity: 1, unitPrice: 100, vatAmount: 5 }], ...extra,
});
const balanced = async () => { const [sum] = await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"); assert.ok(Number(sum.d) > 0); assert.equal(Number(sum.d), Number(sum.c)); };

test("Fix 862: a Paid now bill makes its own payment voucher for every user who may add bills", () => withBooks(async (run, signIn) => {
  await seed();
  await signIn("accountant", "ACCOUNTANT");
  await signIn("buyer", "SALES", (p) => { p.purchases = { view: true, add: true, edit: false, delete: false }; p.vendorPayments = { ...NONE }; });
  await signIn("viewer", "VIEWER");
  const numbers = [];
  for (const [i, who] of ["check-admin", "accountant", "buyer"].entries()) {
    const r = await run("purchases.savePurchase", bill(`B-${i}`), "POST", who);
    assert.equal(r.ok, true, `${who}: ${JSON.stringify(r)}`);
    const [row] = await booksQuery("select v.payment_no, v.amount, v.cash_account, p.status, p.balance from vendor_payments v join purchases p on p.id = v.purchase_id where p.id = $1", [r.value.id]);
    assert.deepEqual({ ...row, amount: Number(row.amount), balance: Number(row.balance) }, { payment_no: r.value.paymentNo, amount: 105, cash_account: "1002", status: "PAID", balance: 0 });
    numbers.push(r.value.paymentNo);
  }
  assert.equal(new Set(numbers).size, 3, "each bill has its own payment voucher");
  const cheque = await run("purchases.savePurchase", bill("B-C", { settleNow: undefined, paymentMethod: "CHEQUE", cashAccount: "6003", chequeNo: "9", chequeDate: today }), "POST", "buyer");
  assert.equal(cheque.ok, true, JSON.stringify(cheque)); assert.ok(cheque.value.paymentNo);
  await balanced();
  // a payment by hand keeps its own right, also with a made-up marker; a viewer still cannot make a bill
  const before = (await booksQuery("select count(*)::int as n from vendor_payments"))[0].n;
  for (const extra of [{}, { BILL_PAYMENT: true }, { "Symbol(payment of the bill being saved)": true }]) {
    const r = await run("purchases.saveVendorPayment", { supplierId: "s1", paymentDate: today, amount: 10, paymentMethod: "CASH", cashAccount: "1002", ...extra }, "POST", "buyer");
    assert.equal(r.ok, false); assert.match(r.error, /permission/);
  }
  assert.equal((await run("purchases.savePurchase", bill("B-V"), "POST", "viewer")).ok, false);
  // money out of a petty cash sheet keeps asking the Vendor payments right
  const petty = await run("purchases.savePurchase", bill("B-P", { pettyEntryId: "x" }), "POST", "buyer");
  assert.equal(petty.ok, false); assert.match(petty.error, /permission/);
  assert.equal((await booksQuery("select count(*)::int as n from vendor_payments"))[0].n, before);
}));

test("Fix 862: a POS sale makes its receipt for every user who may use POS", () => withBooks(async (run, signIn) => {
  await seed();
  await signIn("till", "SALES", (p) => { p.receipts = { ...NONE }; });
  const numbers = [];
  for (const who of ["check-admin", "till"]) {
    const r = await run("pos.savePosSale", { requestKey: `req-${who}-0001`, customerId: "c1", invoiceDate: today, taxRateId: "tax-vat5", discount: 0, tendered: 200, paymentMethod: "CASH", cashAccount: "1002", items: [{ itemId: "i1", description: "Service visit", quantity: 1, unitPrice: 100 }] }, "POST", who);
    assert.equal(r.ok, true, `${who}: ${JSON.stringify(r)}`); assert.equal(r.value.receipt, 105); assert.equal(r.value.change, 95); assert.ok(r.value.receiptNo);
    numbers.push(r.value.receiptNo);
    assert.equal((await booksQuery("select status from invoices where id = $1", [r.value.invoiceId]))[0].status, "PAID");
  }
  assert.equal(new Set(numbers).size, 2);
  await balanced();
}));

test("Fix 862: Job Work off = no job on a new document and no job screens; a job saved before stays; on = as before", () => withBooks(async (run) => {
  await seed();
  const on = (v) => booksQuery("update settings set job_work_enabled = $1 where id = 'company'", [v]);
  assert.equal((await booksQuery("select job_work_enabled as v from settings where id = 'company'"))[0].v, false, "off for a new company");
  const off = await run("jobs.listJobs", undefined, "GET"); assert.equal(off.ok, false); assert.match(off.error, /switched off for this company/);

  const move = (await import("node:fs")).readFileSync(new URL("../migrations/0161_job_work_switch.sql", import.meta.url), "utf8");
  await booksQuery(move); assert.equal((await booksQuery("select job_work_enabled as v from settings where id = 'company'"))[0].v, false, "a company without jobs stays off");
  await booksQuery("insert into jobs(id,job_no,name,customer_id,status) values('j1','JOB-1','Villa','c1','Active')");
  await booksQuery(move); assert.equal((await booksQuery("select job_work_enabled as v from settings where id = 'company'"))[0].v, true, "a company that uses jobs keeps them");

  assert.equal((await run("jobs.listJobs", undefined, "GET")).value.jobs.length, 1);
  const withJob = (x) => ({ ...x, items: x.items.map((l) => ({ ...l, jobId: "j1" })) });
  const a = await run("sales.saveInvoice", withJob(sale())); assert.equal(a.ok, true, JSON.stringify(a));
  const jobOf = async (table, key, id) => (await booksQuery(`select id, job_id from ${table} where ${key} = $1`, [id]))[0];
  const line = await jobOf("invoice_items", "invoice_id", a.value.id); assert.equal(line.job_id, "j1");

  await on(false);
  const b = await run("sales.saveInvoice", withJob(sale())); assert.equal(b.ok, true, JSON.stringify(b)); assert.equal((await jobOf("invoice_items", "invoice_id", b.value.id)).job_id, null);
  const p = await run("purchases.savePurchase", withJob(bill("B-J"))); assert.equal(p.ok, true, JSON.stringify(p)); assert.equal((await jobOf("purchase_items", "purchase_id", p.value.id)).job_id, null);
  assert.equal((await booksQuery("select count(*)::int as n from voucher_lines where job_id = 'j1' and voucher_id in (select journal_id from invoices where id = $1)", [b.value.id]))[0].n, 0);
  // the old invoice is edited from a form that shows no Job field
  const edit = await run("sales.saveInvoice", { ...sale(), id: a.value.id, notes: "x", items: [{ id: line.id, itemId: "i1", description: "Service visit", quantity: 2, unitPrice: 100, vatAmount: 10 }] });
  assert.equal(edit.ok, true, JSON.stringify(edit)); assert.equal((await jobOf("invoice_items", "invoice_id", a.value.id)).job_id, "j1", "its job is kept");
  await balanced();
}));
