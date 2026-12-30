// Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity on the real books server.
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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix936-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix936-"));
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
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); return r.value; };
const no = (r, why) => { assert.equal(r.ok, false, JSON.stringify(r).slice(0, 200)); assert.match(r.error, why); return r.error; };
const tb = async () => { const r = await one("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"); assert.equal(Number(r.d).toFixed(2), Number(r.c).toFixed(2)); };
const iso = (d) => d.toISOString().slice(0, 10), local = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const back = (n) => iso(new Date(Date.parse(`${local()}T00:00:00Z`) - n * 86400000));
const near = (a, b, what = "") => assert.ok(Math.abs(Number(a) - Number(b)) < 0.006, `${what} ${a} is not ${b}`);
const linesOf = async (type, id) => (await booksQuery("select l.account_code as c, l.debit::float8 as d, l.credit::float8 as k from voucher_lines l join vouchers v on v.id = l.voucher_id where v.source_type = $1 and v.source_id = $2 and coalesce(v.reversed_by, '') = '' order by l.id", [type, id])).map((l) => [l.c, l.d, l.k]);
const basics = async () => {
  await booksQuery("insert into customers(id,customer_code,name,is_active,phone1) values('c1','CS001','Al Noor Trading',true,'971500000001'),('c2','CS002','Cedar Hotel',true,'')");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,unit_price,is_service,item_kind,item_type) values('i1','I1','Monthly service','NOS',0,100,true,'SERVICE','SALE'),('i2','I2','Filter','NOS',0,40,true,'SERVICE','BOTH')");
};

test("Fix 936: price lists", () => withBooks(async (run, signIn) => {
  await basics();
  await signIn("clerk", "SALES");
  no(await run("price-lists.savePriceList", { name: "Dealer" }), /switched off/);
  assert.deepEqual(ok(await run("price-lists.listPriceLists", {}, "GET")), []);
  ok(await run("masters.saveSettings", { price_lists_on: true }));
  no(await run("price-lists.savePriceList", { name: "Dealer" }, "POST", "clerk"), /permission/);
  no(await run("price-lists.savePriceList", { name: "Dealer", pct: -95 }), /-90/);
  const { id } = ok(await run("price-lists.savePriceList", { name: "Dealer", pct: -10 }));
  no(await run("price-lists.savePriceList", { name: "dealer" }), /already/);
  ok(await run("price-lists.setListPrice", { listId: id, itemId: "i2", price: "33.5" }));
  assert.deepEqual(ok(await run("price-lists.priceListItems", { id, q: "filt" }, "GET")).rows.map((r) => [r.code, r.normal, r.price]), [["I2", 40, 33.5]]);
  // a customer without a list, then with one
  assert.equal(ok(await run("price-lists.customerPrices", { customerId: "c1", itemIds: ["i1", "i2"] }, "GET", "clerk")), null);
  ok(await run("masters.saveCustomer", { id: "c1", customer_code: "CS001", name: "Al Noor Trading", price_list_id: id, no_reminders: false }));
  assert.deepEqual(ok(await run("price-lists.customerPrices", { customerId: "c1", itemIds: ["i1", "i2"] }, "GET", "clerk")), { id, name: "Dealer", pct: -10, prices: { i2: 33.5 } });
  // a save that does not send the list keeps it
  ok(await run("masters.saveCustomer", { id: "c1", customer_code: "CS001", name: "Al Noor Trading LLC" }));
  assert.equal((await one("select price_list_id from customers where id = 'c1'")).price_list_id, id);
  no(await run("price-lists.deletePriceList", { id }), /1 customer uses/);
  // a copy takes the own prices; an empty box goes back to the percentage
  const copy = ok(await run("price-lists.savePriceList", { name: "Dealer 2", pct: 0, copyFrom: id }));
  assert.equal(ok(await run("price-lists.priceListItems", { id: copy.id, own: true }, "GET")).total, 1);
  ok(await run("price-lists.setListPrice", { listId: copy.id, itemId: "i2", price: "" }));
  assert.equal(ok(await run("price-lists.priceListItems", { id: copy.id, own: true }, "GET")).total, 0);
  ok(await run("price-lists.deletePriceList", { id: copy.id }));
  // switched off: the form gets no list prices
  ok(await run("price-lists.savePriceList", { id, name: "Dealer", pct: -10, isActive: false }));
  assert.equal(ok(await run("price-lists.customerPrices", { customerId: "c1", itemIds: ["i1"] }, "GET")), null);
}));

test("Fix 936: repeating invoices", () => withBooks(async (run, signIn) => {
  await basics();
  await signIn("viewer", "VIEWER");
  ok(await run("masters.saveSettings", { repeat_invoices_on: true }));
  const first = back(75), inv = ok(await run("sales.saveInvoice", { customerId: "c1", invoiceDate: first, items: [{ itemId: "i1", description: "Service {month}", quantity: 2, unitPrice: 100, unit: "NOS" }], discount: 10, paymentMethod: "CREDIT" }));
  const src = ok(await run("repeat-invoices.repeatFromInvoice", { invoiceId: inv.id }, "GET"));
  assert.deepEqual([src.customerId, src.payload.items.length, src.payload.discount, src.net], ["c1", 1, 10, 190]);
  no(await run("repeat-invoices.saveRepeatInvoice", { customerId: "c1", every: 0, unit: "MONTH", next: first, payload: src.payload }), /1 to 36/);
  const start = back(31), plan = ok(await run("repeat-invoices.saveRepeatInvoice", { customerId: "c1", title: "Service", every: 2, unit: "WEEK", next: start, payload: src.payload, sourceInvoiceId: inv.id }));
  const list = async () => ok(await run("repeat-invoices.listRepeatInvoices", {}, "GET")).plans[0];
  assert.deepEqual((await list()).due, [start, back(17), back(3)]);
  assert.equal(ok(await run("repeat-invoices.repeatDueCount", {}, "GET")).due, 3);
  assert.equal(ok(await run("repeat-invoices.repeatDueCount", {}, "GET", "viewer")).due, 0);
  no(await run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: start }, "POST", "viewer"), /permission/);
  no(await run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: back(17) }), /oldest/);
  // the same press twice makes one invoice
  const [a, b] = await Promise.all([run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: start }), run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: start })]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  const made = await one("select i.invoice_date::text as d, i.total_amount::float8 as t, i.balance::float8 as b, x.description from invoices i join invoice_items x on x.invoice_id = i.id where i.id = $1", [(a.ok ? a : b).value.id]);
  assert.deepEqual([made.d, made.t, made.b], [start, 199.5, 199.5]);
  assert.match(made.description, /^Service (January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d$/);
  near((await one("select balance::float8 as b from customers where id = 'c1'")).b, 399);
  // leave one out, then a refused save keeps the date due
  ok(await run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: back(17), skip: true }));
  ok(await run("masters.saveSettings", { credit_limit_rule: "STOP" }));
  await booksQuery("update customers set credit_limit = 400 where id = 'c1'");
  no(await run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: back(3) }), /CREDIT_LIMIT/);
  assert.deepEqual((await list()).due, [back(3)]);
  ok(await run("masters.saveSettings", { credit_limit_rule: "SHOW" }));
  ok(await run("repeat-invoices.makeRepeatInvoice", { id: plan.id, due: back(3), date: local() }));
  const now = await list();
  assert.deepEqual([now.due, now.next, now.runs.map((r) => r.status)], [[], back(-11), ["MADE", "SKIPPED", "MADE"]]);
  no(await run("repeat-invoices.saveRepeatInvoice", { id: plan.id, every: 1, unit: "MONTH", next: back(5), payload: now.payload }), /already made/);
  // a changed price counts from the next one; a stopped plan is never due
  ok(await run("repeat-invoices.saveRepeatInvoice", { id: plan.id, every: 1, unit: "MONTH", next: local(), active: false, payload: { ...now.payload, items: [{ ...now.payload.items[0], unitPrice: 120 }] } }));
  assert.deepEqual([(await list()).due, (await list()).net], [[], 230]);
  ok(await run("repeat-invoices.deleteRepeatInvoice", { id: plan.id }));
  assert.equal(Number((await one("select count(*)::int as n from invoices")).n), 3);
  await tb();
}));

test("Fix 936: payment reminders", () => withBooks(async (run, signIn) => {
  await basics();
  await signIn("clerk", "SALES");
  no(await run("payment-reminders.listReminders", {}, "GET"), /switched off/);
  ok(await run("masters.saveSettings", { reminders_on: true, reminder_first_days: 5, reminder_text: "Dear {customer}, {total} is open.\n{list}" }));
  no(await run("masters.saveSettings", { reminder_again_days: 0 }), /1 to 365/);
  const sell = async (customerId, days, price) => ok(await run("sales.saveInvoice", { customerId, invoiceDate: back(days + 1), dueDate: back(days), items: [{ itemId: "i1", description: "Service", quantity: 1, unitPrice: price }], paymentMethod: "CREDIT" }));
  await sell("c1", 40, 1000); await sell("c1", 10, 200); await sell("c1", 2, 300); await sell("c2", 20, 100);
  const list = async () => ok(await run("payment-reminders.listReminders", {}, "GET"));
  let v = await list();
  assert.deepEqual(v.rows.map((r) => [r.name, r.total, r.invoices.length, r.oldestDays, r.state, r.phone]), [["Al Noor Trading", 1260, 2, 40, "ready", "971500000001"], ["Cedar Hotel", 105, 1, 20, "ready", ""]]);
  assert.match(v.rows[0].message, /^Dear Al Noor Trading, AED 1,260\.00 is open\.\n.+ · due \d\d\/\d\d\/\d{4} · AED 1,050\.00/);
  // money on account is taken off, and nothing owed means no reminder
  await booksQuery("update customers set balance = 500 where id = 'c1'"); assert.equal((await list()).rows[0].total, 500);
  await booksQuery("update customers set balance = 0 where id = 'c1'"); assert.deepEqual((await list()).rows.map((r) => r.name), ["Cedar Hotel"]);
  await booksQuery("update customers set balance = 1575 where id = 'c1'");
  // a telephone reminder waits a week; "no reminders" is respected
  ok(await run("payment-reminders.noteReminder", { customerId: "c1", channel: "PHONE", note: "pays on Sunday" }));
  v = await list();
  assert.deepEqual([v.rows[0].state, v.rows[0].last.channel, v.history[0].note], ["waiting", "PHONE", "pays on Sunday"]);
  await booksQuery("update payment_reminders set sent_at = now() - interval '8 days'"); assert.equal((await list()).rows[0].state, "ready");
  ok(await run("masters.saveCustomer", { id: "c1", customer_code: "CS001", name: "Al Noor Trading", phone1: "971500000001", no_reminders: true }));
  assert.equal((await list()).rows[0].state, "off");
  no(await run("payment-reminders.noteReminder", { customerId: "c1", channel: "MESSAGE", message: "x" }), /gets no reminders/);
  assert.equal(Number((await one("select count(*)::int as n from payment_reminders")).n), 1);
}));

test("Fix 936: leave, gratuity provision and final settlement", () => withBooks(async (run, signIn) => {
  const Y = new Date().getFullYear(), join = `${Y - 7}-01-01`, end = `${Y - 1}-12-31`; // seven full years up to the end of last year
  await signIn("viewer", "VIEWER");
  no(await run("staff-benefits.staffBenefits", {}, "GET"), /switched off/);
  no(await run("masters.saveSettings", { staff_benefits: { dayDivisor: 0 } }), /1 to 31/);
  ok(await run("masters.saveSettings", { staff_benefits_on: true }));
  const add = async (name, basic, date) => ok(await run("payroll.saveEmployee", { name, basicSalary: basic, otherAllowances: 500, joinDate: date })).id;
  const e1 = await add("Ravi", 3000, join), e2 = await add("Sara", 6000, `${Y - 1}-07-01`);
  await booksQuery("insert into accounts(id,code,name,type,is_active,account_kind,report_group) values('bk','1777','Main bank','ASSET',true,'bank','asset.current.cash')");
  // leave: into the timesheet, no overlap, no day with work time
  const leave = (d) => run("staff-benefits.saveLeave", { employeeId: e1, kind: "ANNUAL", ...d });
  const l1 = ok(await leave({ from: `${Y - 1}-03-01`, to: `${Y - 1}-03-20` })); assert.equal(l1.days, 20);
  no(await leave({ from: `${Y - 1}-03-20`, to: `${Y - 1}-03-22` }), /already a leave/);
  assert.equal(Number((await one("select count(*)::int as n from employee_timesheets where employee_id = $1 and day_type = 'leave_paid'", [e1])).n), 20);
  await booksQuery("insert into employee_timesheets(id,employee_id,work_date,time_in,time_out,day_type) values('t1',$1,$2,'08:00','18:00','normal')", [e1, `${Y - 1}-04-02`]);
  no(await leave({ from: `${Y - 1}-04-01`, to: `${Y - 1}-04-03` }), /work time on 02\/04/);
  ok(await run("staff-benefits.saveLeaveTerms", { employeeId: e1, days: "", opening: 5, openingDate: `${Y - 2}-12-31` }));
  const fig = async (id = e1) => ok(await run("staff-benefits.settlementFigures", { employeeId: id, lastDay: end }, "GET")).person;
  let p = await fig();
  // 7 years: 5 x 21 + 2 x 30 = 165 days of 100; leave 5 + 30 - 20 = 15 days of 100
  assert.deepEqual([p.gratuity.years, p.gratuity.days, p.gratuity.due, p.leave.left, p.leave.pay], [7, 165, 16500, 15, 1500]);
  p = await fig(e2);
  assert.equal(p.gratuity.due, 0); assert.ok(p.gratuity.full > 2100 && p.gratuity.full < 2130, String(p.gratuity.full)); // half a year is put aside but not due yet
  no(await run("staff-benefits.postProvision", { upTo: end }, "POST", "viewer"), /permission/);
  // a balance that is already in the account counts
  await booksQuery("update accounts set is_active = true where code in ('6004','11000')");
  ok(await run("ledger.saveJournal", { date: `${Y - 1}-01-01`, narration: "Old end of service", lines: [{ code: "11001", debit: 10000, credit: 0 }, { code: "6004", debit: 0, credit: 10000 }] }));
  const view = ok(await run("staff-benefits.previewProvision", { upTo: end }, "GET"));
  assert.deepEqual([view.accounts.gratuityPayable.code, view.gratuity.have, view.accounts.leaveExpense.code, view.accounts.leavePayable.isNew], ["6004", 10000, "11004", true]);
  near(view.gratuity.book, view.gratuity.need - 10000);
  const prov = ok(await run("staff-benefits.postProvision", { upTo: end }));
  no(await run("staff-benefits.postProvision", { upTo: end }), /is posted/);
  const owed = async (code) => Number((await one("select coalesce(sum(l.credit-l.debit),0)::float8 as v from voucher_lines l join vouchers v on v.id = l.voucher_id where l.account_code = $1", [code])).v);
  near(await owed("6004"), view.gratuity.need, "gratuity payable");
  const leavePayable = (await one("select code from accounts where name = 'Leave Salary Payable'")).code;
  // an advance, then the final settlement
  ok(await run("payroll.saveAdvance", { employeeId: e1, type: "advance", amount: 700, entryDate: `${Y - 1}-10-01`, cashAccount: "1777", postingStatus: "posted" }));
  const adv = await one("select id, posting_status from employee_advances"); if (adv.posting_status !== "posted") ok(await run("payroll.postAdvance", { id: adv.id, cashAccount: "1777" }));
  const settle = (d = {}) => run("staff-benefits.settleEmployee", { employeeId: e1, lastDay: end, payDate: local(), cashAccount: "1777", added: 250, addedFor: "Ticket", taken: 50, takenFor: "Uniform", ...d });
  no(await settle({ addedFor: "" }), /what the added/); no(await settle({ cashAccount: "11001" }), /cash or bank/);
  no(await settle({ taken: 99999 }), /more than/);
  const s = ok(await settle()); assert.equal(s.net, 16500 + 1500 + 250 - 50 - 700);
  no(await settle(), /already settled/);
  const entry = await linesOf("StaffSettlement", s.id), sum = (code) => entry.filter((l) => l[0] === code).reduce((n, l) => n + l[1] - l[2], 0);
  near(sum("1777"), -17500); near(sum("6004"), 16500); near(sum(leavePayable), 1500); near(sum("2001"), -700); near(sum("11003"), 250); near(sum("10005"), -50);
  near(sum(view.accounts.gratuityExpense.code), 0); near(sum("11004"), 0); // all of it was put aside before
  assert.equal((await one("select status from employees where id = $1", [e1])).status, "inactive");
  assert.equal(ok(await run("payroll.getEmployee", { id: e1 }, "GET")).outstanding.length, 0);
  no(await run("staff-benefits.deleteLeave", { id: l1.id }), /settlement/);
  // take it back: the books and the advance are as before
  ok(await run("staff-benefits.undoSettlement", { id: s.id, hiSecPin: "5555" }));
  near(await owed("6004"), view.gratuity.need, "after undo");
  assert.equal(ok(await run("payroll.getEmployee", { id: e1 }, "GET")).outstanding[0].outstanding, 700);
  ok(await run("staff-benefits.undoProvision", { id: prov.id, hiSecPin: "5555" }));
  near(await owed("6004"), 10000, "after the provision is taken back");
  // without a provision the settlement is an expense of today
  const s2 = ok(await settle({ added: 0, taken: 0 })), e = await linesOf("StaffSettlement", s2.id), val = (code) => e.filter((l) => l[0] === code).reduce((n, l) => n + l[1] - l[2], 0);
  near(val(view.accounts.gratuityExpense.code), 16500); near(val("11004"), 1500); near(val("1777"), -17300);
  // the next provision counts only the people who are still here
  const later = ok(await run("staff-benefits.previewProvision", { upTo: local() }, "GET")); assert.deepEqual(later.people.map((x) => x.name), ["Sara"]);
  ok(await run("staff-benefits.deleteLeave", { id: ok(await run("staff-benefits.saveLeave", { employeeId: e2, kind: "UNPAID", from: `${Y - 1}-08-01`, to: `${Y - 1}-08-05` })).id }));
  assert.equal(Number((await one("select count(*)::int as n from employee_timesheets where employee_id = $1", [e2])).n), 0);
  await tb();
}));
