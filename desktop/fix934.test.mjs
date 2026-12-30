// Fix 934: the credit limit of a customer (Only show, Warn, Stop) on the real books server.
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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix934-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix934-"));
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
    // the free edition has no starting PIN
    await booksQuery("update settings set hi_sec_pin=$1 where id='company'", [await (await import("../src/lib/password.ts")).hashPassword("5555")]);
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
const one = async (sql, args = []) => (await booksQuery(sql, args))[0];
const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
const PREFIX = "CREDIT_LIMIT: ";
const askOf = (r) => { assert.equal(r.ok, false, JSON.stringify(r).slice(0, 200)); assert.ok(String(r.error).startsWith(PREFIX), String(r.error)); return JSON.parse(r.error.slice(PREFIX.length)); };
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300)); return r.value; };
const line = (net, extra = {}) => [{ itemId: "i1", description: "Service visit", quantity: 1, unitPrice: net, amount: net, vatAmount: Math.round(net * 5) / 100, ...extra }];
const inv = (net, extra = {}) => ({ customerId: "c1", invoiceDate: day(0), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT", items: line(net), ...extra });
const balance = async (id = "c1") => Number((await one("select balance from customers where id = $1", [id])).balance);
const count = async () => Number((await one("select count(*)::int as n from invoices")).n);
const audits = () => booksQuery("select entity_no, notes, amount, customer_name from audit_logs where action = 'CREDIT_LIMIT_OVERRIDE' order by created_at");
const setRule = async (run, data) => ok(await run("masters.saveSettings", data));

async function seed() {
  await booksQuery("insert into customers(id,customer_code,name,is_active,credit_limit) values('c1','CS001','Bright Star Cafe',true,1000),('c2','CS002','No Limit LLC',true,null)");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,unit_price,is_service,item_kind) values('i1','I1','Service visit','NOS',0,100,true,'SERVICE')");
}
const tb = async () => { const r = await one("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"); assert.equal(Number(r.d).toFixed(2), Number(r.c).toFixed(2)); };

test("Fix 934: Only show, Warn, Stop, the right with a reason, and what is never stopped", () => withBooks(async (run, signIn) => {
  await seed();
  await signIn("seller", "SALES");
  await signIn("blind", "SALES", (p) => { p.customers = { view: false, add: false, edit: false, delete: false }; p.receipts = { view: false, add: false, edit: false, delete: false }; });
  await signIn("boss", "ACCOUNTANT", (p) => { p.creditOver = { view: true, add: false, edit: false, delete: false }; });

  // a company that changed nothing: saved, and told after the save
  const s = ok(await run("masters.getMe", {}, "GET")).settings;
  assert.deepEqual([s.credit_limit_rule, s.credit_overdue_on, s.credit_overdue_days, s.credit_count_cheques], ["SHOW", false, 60, false]);
  const first = ok(await run("sales.saveInvoice", inv(800), "POST", "seller")); // 840
  const shown = ok(await run("sales.saveInvoice", inv(300), "POST", "seller")); // 1,155
  assert.match(shown.creditWarning, /credit limit/);
  assert.equal(await balance(), 1155);
  ok(await run("sales.deleteInvoice", { id: shown.id, hiSecPin: "5555" }));
  assert.equal(await balance(), 840);

  // Warn: nothing is saved until the answer for these figures comes back
  await setRule(run, { credit_limit_rule: "WARN" });
  const n = await count();
  const ask = askOf(await run("sales.saveInvoice", inv(300), "POST", "seller"));
  assert.deepEqual(ask.figures, { balance: 840, cheques: 0, adds: 315, after: 1155, limit: 1000, over: 155 });
  assert.equal(ask.rule, "WARN"); assert.equal(ask.may, true); assert.equal(ask.name, "Bright Star Cafe"); assert.equal(ask.overdue, null);
  assert.equal(await count(), n); assert.equal(await balance(), 840);
  // an answer for other figures is asked again
  const other = askOf(await run("sales.saveInvoice", inv(400, { creditLimitOk: { key: ask.key, reason: "" } }), "POST", "seller"));
  assert.notEqual(other.key, ask.key);
  const warned = ok(await run("sales.saveInvoice", inv(300, { creditLimitOk: { key: ask.key, reason: "" } }), "POST", "seller"));
  assert.equal(warned.creditWarning, undefined, "not told a second time");
  assert.equal(await balance(), 1155);
  let log = await audits();
  assert.equal(log.length, 1); assert.equal(log[0].entity_no, warned.invoiceNo); assert.match(log[0].notes, /new balance 1155, limit 1000, over by 155/);
  assert.equal(log[0].customer_name, "Bright Star Cafe");

  // Stop: refused without the right, whatever is sent
  await setRule(run, { credit_limit_rule: "STOP" });
  const stop = askOf(await run("sales.saveInvoice", inv(100), "POST", "seller"));
  assert.equal(stop.may, false); assert.equal(stop.receipts, true);
  askOf(await run("sales.saveInvoice", inv(100, { creditLimitOk: { key: stop.key, reason: "I want to" } }), "POST", "seller"));
  // a person who may not see customers gets no figures
  const hidden = askOf(await run("sales.saveInvoice", inv(100), "POST", "blind"));
  assert.equal(hidden.figures, null); assert.equal(hidden.overLimit, true); assert.equal(hidden.receipts, false);
  // with the right a written reason is needed
  const may = askOf(await run("sales.saveInvoice", inv(100), "POST", "boss"));
  assert.equal(may.may, true);
  askOf(await run("sales.saveInvoice", inv(100, { creditLimitOk: { key: may.key, reason: " ok " } }), "POST", "boss"));
  const above = ok(await run("sales.saveInvoice", inv(100, { creditLimitOk: { key: may.key, reason: "Cheque promised for Sunday" } }), "POST", "boss"));
  log = await audits();
  assert.equal(log.length, 2); assert.match(log[1].notes, /Reason: Cheque promised for Sunday/);
  assert.equal(await balance(), 1260);

  // an old invoice: the same or a lower amount is always allowed, a higher one is asked with the balance without it
  ok(await run("sales.saveInvoice", inv(100, { id: above.id, invoiceNo: above.invoiceNo, notes: "text only" }), "POST", "boss"));
  ok(await run("sales.saveInvoice", inv(90, { id: above.id, invoiceNo: above.invoiceNo }), "POST", "boss"));
  assert.equal(await balance(), 1249.5);
  const higher = askOf(await run("sales.saveInvoice", inv(120, { id: above.id, invoiceNo: above.invoiceNo }), "POST", "boss"));
  assert.deepEqual([higher.figures.balance, higher.figures.adds, higher.figures.after], [1155, 126, 1281]);
  assert.equal(await balance(), 1249.5, "a refused edit changes nothing");

  // paid at once: never stopped; a customer without a limit: never stopped by the limit
  ok(await run("sales.saveInvoice", inv(500, { paymentMethod: "CASH", cashAccount: "1002" }), "POST", "seller"));
  ok(await run("sales.saveInvoice", inv(500, { paymentMethod: "CASH", cashAccount: "1002", settleNow: true }), "POST", "seller"));
  ok(await run("sales.saveInvoice", inv(5000, { customerId: "c2" }), "POST", "seller"));
  assert.equal(await balance(), 1249.5);
  // not checked: quotation, proforma
  const pro = ok(await run("sales.saveProforma", { customerId: "c1", proformaDate: day(0), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, items: line(200) }));
  // but the proforma that becomes an invoice is
  const conv = askOf(await run("sales.convertProforma", { id: pro.id }, "POST", "seller"));
  assert.equal(conv.figures.adds, 210);
  assert.equal((await one("select status from proformas where id = $1", [pro.id])).status === "CONVERTED", false);
  const mayConv = askOf(await run("sales.convertProforma", { id: pro.id }, "POST", "boss"));
  ok(await run("sales.convertProforma", { id: pro.id, creditLimitOk: { key: mayConv.key, reason: "Old customer" } }, "POST", "boss"));
  assert.equal(await balance(), 1459.5);
  assert.equal((await audits()).length, 3);
  // an answer sent by hand cannot switch the check off, and a request cannot say what was paid
  askOf(await run("sales.saveInvoice", inv(100, { creditLimitOk: true, PAID_WITH_INVOICE: 105, "Symbol(received together with the invoice being saved)": 105 }), "POST", "seller"));
  assert.equal(first.creditWarning, undefined);
  await tb();
}));

test("Fix 934: POS on credit, cheques that are not cleared yet, and overdue invoices", () => withBooks(async (run, signIn) => {
  await seed();
  await signIn("till", "SALES", (p) => { p.creditOver = { view: true, add: false, edit: false, delete: false }; });
  await setRule(run, { credit_limit_rule: "STOP" });
  let key = 0;
  const pos = (net, tendered, method, extra = {}) => run("pos.savePosSale", { requestKey: `req-credit-${++key}`, customerId: "c1", invoiceDate: day(0), taxRateId: "tax-vat5", discount: 0, tendered, paymentMethod: method, cashAccount: "1002", items: line(net), ...extra }, "POST", "till");
  // paid in full at the till: never stopped, also far above the limit
  ok(await pos(5000, 5250, "CASH"));
  assert.equal(await balance(), 0);
  // on credit: the whole bill counts
  const credit = askOf(await pos(1200, 0, "CREDIT"));
  assert.equal(credit.figures.adds, 1260);
  const sold = ok(await pos(1200, 0, "CREDIT", { creditLimitOk: { key: credit.key, reason: "Manager agreed" } }));
  assert.equal(await balance(), 1260); assert.ok(sold.invoiceNo);
  assert.equal((await audits()).length, 1);

  // a post-dated cheque takes the balance down at once; counted only while the switch is on
  ok(await run("sales.saveReceipt", { customerId: "c1", invoiceId: sold.invoiceId, receiptDate: day(0), amount: 1260, paymentMethod: "PDC", cashAccount: "1006", chequeNo: "551", chequeDate: day(-30), bankName: "Bank" }));
  assert.equal(await balance(), 0);
  const plain = ok(await run("sales.saveInvoice", inv(100)));
  await setRule(run, { credit_count_cheques: true });
  const cheque = askOf(await run("sales.saveInvoice", inv(100)));
  assert.deepEqual(cheque.figures, { balance: 105, cheques: 1260, adds: 105, after: 1470, limit: 1000, over: 470 });
  const facts = ok(await run("sale-facts.saleFacts", { side: "sale", partyId: "c1" }, "GET"));
  assert.equal(facts.party.rule, "STOP"); assert.equal(facts.party.cheques, 1260);
  await setRule(run, { credit_count_cheques: false });

  // overdue: also for a customer without a limit, from the chosen number of days on
  await assert.rejects(async () => { const r = await run("masters.saveSettings", { credit_overdue_days: 0 }); if (!r.ok) throw new Error(r.error); }, /1 to 999 days/);
  await setRule(run, { credit_overdue_on: true, credit_overdue_days: 30 });
  await run("sales.saveInvoice", inv(100, { customerId: "c2", invoiceDate: day(29), dueDate: day(29) }));
  ok(await run("sales.saveInvoice", inv(100, { customerId: "c2" })));
  await booksQuery("update invoices set due_date = $1 where customer_id = 'c2' and invoice_date::date = $2::date", [day(30), day(29)]);
  const late = askOf(await run("sales.saveInvoice", inv(100, { customerId: "c2" })));
  assert.equal(late.overLimit, false); assert.equal(late.figures, null);
  assert.deepEqual(late.overdue, { amount: 105, count: 1, oldestDays: 30, allowedDays: 30 });
  ok(await run("sales.saveInvoice", inv(100, { customerId: "c2", creditLimitOk: { key: late.key, reason: "Paid tomorrow" } })));
  assert.match((await audits()).at(-1).notes, /Overdue invoices: 105, oldest 30 days\. Reason: Paid tomorrow/);
  // Only show switches everything off again
  await setRule(run, { credit_limit_rule: "SHOW" });
  ok(await run("sales.saveInvoice", inv(100, { customerId: "c2" })));
  ok(await run("sales.saveInvoice", inv(2000)));
  assert.ok(plain.id);
  await tb();
}));
