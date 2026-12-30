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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix860-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix860-"));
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
const sale = (extra = {}) => ({
  customerId: "c1", invoiceDate: today, vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, settleNow: true, paymentMethod: "CASH", cashAccount: "1002",
  items: [{ itemId: "i1", description: "Service visit", quantity: 1, unitPrice: 100, vatAmount: 5 }], ...extra,
});

test("Fix 860: every user who may make an invoice gets the same Paid now receipt as the administrator", () => withBooks(async (run, signIn) => {
  await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha')");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,is_service,item_kind) values('i1','I1','Service visit','NOS',0,true,'SERVICE')");
  await signIn("accountant", "ACCOUNTANT");
  await signIn("sales", "SALES");
  await signIn("norights", "SALES", (p) => { p.receipts = { ...NONE }; });
  await signIn("viewer", "VIEWER");
  const users = ["check-admin", "accountant", "sales", "norights"];

  // the Cash / bank box: the same list for all, without balances or bank numbers
  const lists = [];
  for (const who of [...users, "viewer"]) { const r = await run("ledger.listMoneyAccounts", undefined, "GET", who); assert.equal(r.ok, true, who); lists.push(r.value); }
  for (const list of lists) assert.deepEqual(list, lists[0]);
  assert.ok(["1001", "1002", "1005", "6003"].every((code) => lists[0].some((row) => row.code === code)), JSON.stringify(lists[0].map((row) => row.code)));
  assert.deepEqual(Object.keys(lists[0][0]).sort(), ["accountKind", "code", "isActive", "name", "reportGroup", "type"]);
  assert.equal((await run("ledger.listAccounts", { q: "" }, "GET", "sales")).ok, false, "the chart of accounts keeps its own right");

  const numbers = [];
  for (const who of users) {
    const r = await run("sales.saveInvoice", sale(), "POST", who);
    assert.equal(r.ok, true, `${who}: ${JSON.stringify(r)}`);
    const [row] = await booksQuery("select r.receipt_no, r.amount, r.cash_account, r.payment_method, i.status, i.balance, i.payment_method as terms from receipts r join invoices i on i.id = r.invoice_id where i.id = $1", [r.value.id]);
    assert.deepEqual({ ...row, amount: Number(row.amount), balance: Number(row.balance) }, { receipt_no: r.value.receiptNo, amount: 105, cash_account: "1002", payment_method: "CASH", status: "PAID", balance: 0, terms: "CREDIT" });
    numbers.push(r.value.receiptNo);
  }
  assert.equal(new Set(numbers).size, users.length, "each invoice has its own receipt voucher");
  const cheque = await run("sales.saveInvoice", sale({ settleNow: undefined, paymentMethod: "CHEQUE", cashAccount: "1005", chequeNo: "77", chequeDate: today }), "POST", "norights");
  assert.equal(cheque.ok, true, JSON.stringify(cheque)); assert.ok(cheque.value.receiptNo);
  const [sum] = await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines");
  assert.equal(Number(sum.d), Number(sum.c)); assert.ok(Number(sum.d) > 0);

  // the Receipts screen keeps its own rights, and a request cannot claim to be an invoice's receipt
  const byHand = { customerId: "c1", receiptDate: today, amount: 10, paymentMethod: "CASH", cashAccount: "1002" };
  const before = (await booksQuery("select count(*)::int as n from receipts"))[0].n;
  for (const extra of [{}, { INVOICE_RECEIPT: true }, { "Symbol(receipt of the invoice being saved)": true }]) {
    const r = await run("sales.saveReceipt", { ...byHand, ...extra }, "POST", "norights");
    assert.equal(r.ok, false); assert.match(r.error, /permission/);
  }
  assert.equal((await run("sales.saveInvoice", sale(), "POST", "viewer")).ok, false, "a viewer still cannot make an invoice");
  assert.equal((await booksQuery("select count(*)::int as n from receipts"))[0].n, before);
  const own = await run("sales.saveReceipt", { ...byHand, advanceAck: 10 }, "POST", "sales");
  assert.equal(own.ok, true, JSON.stringify(own));
}));

test("Fix 860: Receipts switched off in the licence refuses Paid now for everybody, and saves nothing", () => withBooks(async (run) => {
  await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha')");
  rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: ["invoices", "customers", "inventory", "accounts", "licenceV9"] });
  const r = await run("sales.saveInvoice", sale({ items: [{ description: "Work", quantity: 1, unitPrice: 100, vatAmount: 5 }] }));
  assert.equal(r.ok, false); assert.match(r.error, /switched off/);
  assert.equal((await booksQuery("select count(*)::int as n from invoices"))[0].n, 0);
}));
