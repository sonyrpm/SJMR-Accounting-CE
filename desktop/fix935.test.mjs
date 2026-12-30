// Fix 935: bank reconciliation on the real books server.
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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix935-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix935-"));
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
const YEAR = new Date().getUTCFullYear() - 1, D = (m, d) => `${YEAR}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const line = (date, text, amount, extra = {}) => ({ date, text, chequeNo: "", amount, balance: null, ...extra });
const vouchers = async () => Number((await one("select count(*)::int as n from vouchers")).n);

test("Fix 935: import, tick, add, finish, protect and open again", () => withBooks(async (run, signIn) => {
  await booksQuery("insert into customers(id,customer_code,name,is_active) values('c1','CS001','Al Noor Trading',true),('c2','CS002','Cedar Hotel',true)");
  await booksQuery("insert into suppliers(id,supplier_code,name,is_active) values('s1','VA001','Gulf Filters',true),('s2','VA002','The Bank',true)");
  await booksQuery("insert into items(id,code,name,unit,stock_qty,unit_price,is_service,item_kind,expense_account) values('i1','I1','Bank charges','NOS',0,0,true,'SERVICE','12000')");
  await signIn("clerk", "SALES");
  await signIn("acc", "ACCOUNTANT");
  await booksQuery("insert into accounts(id,code,name,type,is_active,account_kind,report_group) values('bk','1777','Main bank','ASSET',true,'bank','asset.current.cash')");
  const BANK = "1777", get = async (extra = {}, who = "acc") => ok(await run("bank-recon.getBankRecon", { account: BANK, ...extra }, "GET", who));

  // switched off: nobody; switched on: only with the right
  no(await run("bank-recon.getBankRecon", { account: BANK }, "GET"), /switched off/);
  ok(await run("masters.saveSettings", { bank_recon_on: true }));
  no(await run("bank-recon.getBankRecon", { account: BANK }, "GET", "clerk"), /do not have the right/);

  // enough is due, so that no advance is asked about
  await booksQuery("update customers set balance = 900000"); await booksQuery("update suppliers set balance = 900000");
  const receipt = (customerId, date, amount, extra = {}) => run("sales.saveReceipt", { customerId, receiptDate: date, amount, paymentMethod: "BANK_TRANSFER", cashAccount: BANK, ...extra });
  const pay = (date, amount, extra = {}) => run("purchases.saveVendorPayment", { supplierId: "s1", paymentDate: date, amount, paymentMethod: "BANK_TRANSFER", cashAccount: BANK, ...extra });
  const journal = (date, amount, chequeNo = "") => run("ledger.saveJournal", { date, narration: "Cheque paid", lines: [{ code: "11000", debit: amount, credit: 0 }, { code: BANK, debit: 0, credit: amount, chequeNo }] });
  await booksQuery("update accounts set is_active = true where code = '11000'");
  // October: the start; November: the month to reconcile
  ok(await receipt("c1", D(10, 5), 42500));
  const r1 = ok(await receipt("c1", D(11, 3), 5250));
  ok(await journal(D(11, 1), 3150, "000451"));
  ok(await receipt("c2", D(11, 9), 2000));
  const a = ok(await receipt("c1", D(11, 17), 1995)), b = ok(await receipt("c2", D(11, 18), 1425));
  ok(await receipt("c2", D(11, 8), 3150));
  ok(await pay(D(11, 29), 4200));
  ok(await receipt("c1", D(11, 30), 1000));

  let v = await get({ end: D(11, 30) });
  assert.deepEqual(v.start, { date: D(10, 31), balance: 42500, first: true });
  const file = [
    line(D(10, 20), "Before the start", 77),
    line(D(11, 3), "TRF AL NOOR 88123", 5250), line(D(11, 5), "CHQ 451 CLEARING", -3150), line(D(11, 9), "CASH DEP", 2000), line(D(11, 18), "CARD SETTLEMENT", 3420),
    line(D(11, 25), "TRF CEDAR", 3150), line(D(11, 28), "Monthly charge Nov 2025", -52.5),
  ];
  ok(await run("bank-recon.startBankRecon", { account: BANK, end: D(11, 30), closing: 53117.5 }, "POST", "acc"));
  const before = await vouchers();
  const got = ok(await run("bank-recon.importBankLines", { account: BANK, lines: file, columns: { date: "Date" }, fileName: "nov.xlsx" }, "POST", "acc"));
  assert.deepEqual(got, { added: 6, here: 0, finished: 1, ticked: 3 });
  // the same file again brings nothing
  assert.deepEqual(ok(await run("bank-recon.importBankLines", { account: BANK, lines: file }, "POST", "acc")), { added: 0, here: 6, finished: 1, ticked: 0 });
  assert.equal(await vouchers(), before, "importing and ticking make no entry in the books");
  v = await get();
  assert.deepEqual(v.lines.map((l) => l.state), ["ticked", "ticked", "ticked", "none", "maybe", "none"]);
  assert.equal(v.left, 53117.5 - 42500 - 5250 + 3150 - 2000);
  assert.deepEqual(v.columns, { date: "Date" });
  const byAmount = (n) => v.entries.find((e) => e.amount === n), L = (t) => v.lines.find((l) => l.text.startsWith(t));

  // two entries for one bank line: only when they add up
  no(await run("bank-recon.tickBank", { account: BANK, lineIds: [L("CARD").id], entryIds: [byAmount(1995).id] }, "POST", "acc"), /must be equal/);
  ok(await run("bank-recon.tickBank", { account: BANK, lineIds: [L("CARD").id], entryIds: [byAmount(1995).id, byAmount(1425).id] }, "POST", "acc"));
  no(await run("bank-recon.tickBank", { account: BANK, lineIds: [], entryIds: [byAmount(1995).id] }, "POST", "acc"), /ticked already/);
  // "No" and "Yes, same"
  const cedar = L("TRF CEDAR");
  ok(await run("bank-recon.refuseBankMatch", { account: BANK, lineId: cedar.id, entryId: cedar.entryId }, "POST", "acc"));
  assert.equal((await get()).lines.find((l) => l.id === cedar.id).state, "none");
  ok(await run("bank-recon.tickBank", { account: BANK, lineIds: [cedar.id], entryIds: [cedar.entryId] }, "POST", "acc"));
  no(await run("bank-recon.finishBankRecon", { account: BANK }, "POST", "acc"), /1 bank line is not ticked/);

  // the missing bank charge with tax becomes a purchase bill and its payment; everything or nothing
  const charge = L("Monthly"), options = ok(await run("bank-recon.bankAddOptions", { account: BANK, lineId: charge.id }, "GET", "acc"));
  assert.equal(options.suggestion, null); assert.ok(options.services.some((x) => x.id === "i1")); assert.ok(options.money.every((x) => x.code !== BANK));
  const add = (extra) => run("bank-recon.addFromBank", { account: BANK, lineId: charge.id, kind: "expense", remember: true, ...extra }, "POST", "acc");
  const n0 = await vouchers();
  no(await add({ tax: { supplierId: "s2", billNo: "B-1", itemId: "i1", rateId: "tax-vat5", net: 40 } }), /./);
  assert.equal(await vouchers(), n0, "nothing half saved");
  no(await run("bank-recon.addFromBank", { account: BANK, lineId: charge.id, kind: "receipt", customerId: "c1" }, "POST", "acc"), /cannot be a receipt/);
  ok(await add({ tax: { supplierId: "s2", billNo: "B-1", itemId: "i1", rateId: "tax-vat5", net: 50 } }));
  const bill = await one("select subtotal, vat_amount, total_amount, status from purchases where supplier_id = 's2'");
  assert.deepEqual([Number(bill.subtotal), Number(bill.vat_amount), Number(bill.total_amount), bill.status], [50, 2.5, 52.5, "PAID"]);

  v = await get();
  assert.equal(v.left, 0);
  assert.deepEqual(v.figures, { book: 49917.5, notPresented: 4200, notCredited: 1000, older: 0, should: 53117.5, closing: 53117.5, difference: 0 });
  // an entry ticked in the open month is edited with the same amount: the tick follows; with another amount the line is open again
  ok(await receipt("c1", D(11, 3), 5250, { id: r1.id, receiptNo: r1.receiptNo, notes: "new text", customerId: "c2" }));
  assert.equal((await get()).left, 0);
  ok(await receipt("c2", D(11, 3), 5000, { id: r1.id, receiptNo: r1.receiptNo }));
  v = await get();
  assert.equal(v.left, 5250); assert.equal(L("TRF AL").state === "ticked", false);
  no(await run("bank-recon.finishBankRecon", { account: BANK }, "POST", "acc"), /not ticked/);
  assert.deepEqual(ok(await run("bank-recon.tickEqualLines", { account: BANK }, "POST", "acc")), { ticked: 0 });
  ok(await receipt("c1", D(11, 3), 5250, { id: r1.id, receiptNo: r1.receiptNo }));
  assert.deepEqual(ok(await run("bank-recon.tickEqualLines", { account: BANK }, "POST", "acc")), { ticked: 1 });

  const done = ok(await run("bank-recon.finishBankRecon", { account: BANK }, "POST", "acc"));
  const report = ok(await run("bank-recon.bankReconReport", { id: done.id }, "GET", "acc"));
  assert.equal(report.figures.difference, 0); assert.deepEqual(report.open.map((e) => e.amount), [-4200, 1000]);
  assert.deepEqual(ok(await run("bank-recon.bankDoneTo", {}, "GET", "acc")), { [BANK]: D(11, 30) });
  assert.deepEqual(ok(await run("bank-recon.bankMark", { kind: "receipt", id: r1.id }, "GET", "acc")), { date: D(11, 3) });
  assert.deepEqual(ok(await run("bank-recon.bankMark", { kind: "receipt", id: a.id }, "GET", "acc")), { date: D(11, 18) });

  // a finished entry: the PIN first; the open cheque is free
  const change = () => receipt("c1", D(11, 3), 5200, { id: r1.id, receiptNo: r1.receiptNo });
  const asked = no(await change(), /finished up to 30\/11\/\d{4}\. BANK_DONE:/);
  const { voucherId } = JSON.parse(asked.slice(asked.indexOf("BANK_DONE:") + 10));
  no(await run("bank-recon.allowBankChange", { voucherId, hiSecPin: "0000" }), /PIN/);
  no(await change(), /BANK_DONE/);
  ok(await run("bank-recon.allowBankChange", { voucherId, hiSecPin: "5555" }));
  ok(await change());
  assert.equal((await get()).changed.length, 1, "the finished month names the changed entry");
  const backAsk = no(await receipt("c1", D(11, 3), 5250, { id: b.id, receiptNo: b.receiptNo }), /BANK_DONE/);
  assert.ok(backAsk);
  ok(await run("masters.saveSettings", { bank_protect_on: false }));
  ok(await receipt("c2", D(11, 18), 1425, { id: b.id, receiptNo: b.receiptNo, notes: "free while the protection is off", receiptDate: D(11, 17) }));
  ok(await run("masters.saveSettings", { bank_protect_on: true }));

  // the next month starts where this one ended; the open entries come again
  v = await get();
  assert.deepEqual(v.start, { date: D(11, 30), balance: 53117.5, first: false });
  no(await run("bank-recon.startBankRecon", { account: BANK, end: D(11, 15), closing: 1 }, "POST", "acc"), /must be after/);
  ok(await run("bank-recon.startBankRecon", { account: BANK, end: D(12, 31), closing: 49917.5, startBalance: 9 }, "POST", "acc"));
  v = await get();
  assert.equal(v.recon.startBalance, 53117.5, "the start cannot be typed after the first month");
  assert.ok(v.entries.some((e) => e.amount === -4200 && !e.ticked) && v.entries.some((e) => e.amount === 1000 && !e.ticked));
  // no file: tick by hand
  ok(await run("bank-recon.tickBank", { account: BANK, entryIds: [byAmount(-4200).id, byAmount(1000).id] }, "POST", "acc"));
  v = await get();
  assert.equal(v.left, 0);
  // the changed entry of November is seen as an older difference, never hidden
  assert.notEqual(v.figures.older, 0);

  // open again: only the last, with PIN and reason
  no(await run("bank-recon.reopenBankRecon", { id: done.id, hiSecPin: "0000", reason: "wrong entry" }), /PIN/);
  no(await run("bank-recon.reopenBankRecon", { id: done.id, hiSecPin: "5555", reason: "x" }), /Write why/);
  ok(await run("bank-recon.finishBankRecon", { account: BANK }, "POST", "acc"));
  no(await run("bank-recon.reopenBankRecon", { id: done.id, hiSecPin: "5555", reason: "wrong entry" }), /Only the last/);
  const last = (await get()).done[0];
  ok(await run("bank-recon.reopenBankRecon", { id: last.id, hiSecPin: "5555", reason: "wrong entry" }));
  ok(await run("bank-recon.reopenBankRecon", { id: done.id, hiSecPin: "5555", reason: "wrong entry" }));
  v = await get();
  assert.equal(v.recon.end, D(11, 30)); assert.equal(v.left, 5250);
  assert.ok(Number((await one("select count(*)::int as n from audit_logs where action like 'BANK_%'")).n) >= 6);
  await tb();
}));
