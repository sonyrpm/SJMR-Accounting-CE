// Fix 258 / 259: a small leftover (0.01) on an invoice is settled as a small discount by the receipt that leaves it (switch + limit in
// Settings), and the leftovers already there can be settled one receipt each. Real books server, real bundle, real handlers.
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
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted, ip = "127.0.0.1", method = "POST") {
  if (headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && body && body.userId && ip === "127.0.0.1") {
    headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix258-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix258-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ invoices: { view: true, add: true }, purchases: { view: true, add: true }, receipts: { view: true }, vendorPayments: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    // the real chart of accounts, tax rates and places of supply of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts");
    await auth.seedCoa(booksSql());
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}


const line = { description: "Service", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 };
const invoice = (extra = {}) => ({ customerId: "c1", invoiceDate: "2026-10-24", items: [line], paymentMethod: "CREDIT", ...extra });
// an invoice of 105.00; a receipt of 104.99 leaves 0.01
const TOTAL = 105;
const PAYS = 104.99;
const setSmall = (on, limit = 0.05) => booksQuery("update settings set small_balance_settle = $1, small_balance_limit = $2 where id = 'company'", [on, limit]);
async function trialBalanceIsZero() {
  const r = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
  return Math.abs(Number(r.d) - Number(r.c)) < 0.005;
}
const inv = async (id) => (await booksQuery("select total_amount, paid_amount, balance, status from invoices where id=$1", [id]))[0];
const cust = async () => Math.round(Number((await booksQuery("select balance from customers where id='c1'"))[0].balance) * 100) / 100;
let CASH = "";
const cashCode = async () => CASH || (CASH = String((await booksQuery("select code from accounts where account_kind = 'cash' and coalesce(is_active, true) = true order by code limit 1"))[0].code));
const receipt = async (invoiceId, amount, extra = {}) => ({ customerId: "c1", amount, receiptDate: "2026-10-25", paymentMethod: "CASH", cashAccount: await cashCode(), allocations: [{ id: invoiceId, amount }], ...extra });

test("switch OFF (default): 104.99 on 105.00 leaves 0.01 and PARTIALLY PAID, as before", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice());
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const id = saved.json.value.id;
    const r = await run("sales.saveReceipt", await receipt(id, PAYS));
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const i = await inv(id);
    assert.ok(Math.abs(Number(i.balance) - 0.01) < 0.0001);
    assert.equal(i.status, "PARTIALLY_PAID");
    assert.ok(Math.abs((await cust()) - 0.01) < 0.0001);
  });
});

test("switch ON: the 0.01 is added to the receipt as a discount; invoice PAID 0.00, customer 0.00, journal balanced", async () => {
  await withBooks(async () => {
    await setSmall(true);
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    const r = await run("sales.saveReceipt", await receipt(id, PAYS));
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const i = await inv(id);
    assert.equal(Number(i.balance), 0);
    assert.equal(i.status, "PAID");
    assert.equal(Number(i.paid_amount), TOTAL);
    assert.equal(await cust(), 0);
    const rec = (await booksQuery("select amount, discount_amount, notes from receipts where id=$1", [r.json.value.id]))[0];
    assert.equal(Number(rec.amount), PAYS);
    assert.equal(Number(rec.discount_amount), 0.01);
    assert.match(String(rec.notes), /Small balance 0\.01 settled as discount/);
    const disc = (await booksQuery("select coalesce(sum(vl.debit),0) as d from voucher_lines vl join vouchers v on v.id = vl.voucher_id where v.source_type='Receipt' and v.source_id=$1 and vl.narration = 'Sales Discount'", [r.json.value.id]))[0];
    assert.equal(Number(disc.d), 0.01, "Discount Allowed is debited by the small balance");
    assert.equal(await trialBalanceIsZero(), true);
  });
});

test("switch ON: a leftover above the limit is not touched; the limit is respected", async () => {
  await withBooks(async () => {
    await setSmall(true, 0.05);
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    const r = await run("sales.saveReceipt", await receipt(id, 104.89));
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const i = await inv(id);
    assert.equal(Number(i.balance), 0.11, "0.11 left is above 0.05, so it stays");
    assert.equal(i.status, "PARTIALLY_PAID");
    assert.equal(Number((await booksQuery("select discount_amount from receipts where id=$1", [r.json.value.id]))[0].discount_amount), 0);
  });
});

test("switch ON: a receipt without allocations on a single invoice link settles the leftover too", async () => {
  await withBooks(async () => {
    await setSmall(true);
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    const r = await run("sales.saveReceipt", { customerId: "c1", amount: PAYS, receiptDate: "2026-10-25", paymentMethod: "CASH", cashAccount: await cashCode(), invoiceId: id });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const i = await inv(id);
    assert.equal(Number(i.balance), 0);
    assert.equal(i.status, "PAID");
    assert.equal(await cust(), 0);
  });
});

test("clear existing: one JV journal settles the 0.01 invoice; no receipt, no RV number is used", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    await run("sales.saveReceipt", await receipt(id, PAYS));
    const receiptsBefore = Number((await booksQuery("select count(*) as n from receipts"))[0].n);
    const nextRv = (await booksQuery("select next_receipt_no from settings where id = 'company'"))[0].next_receipt_no;
    const list = await run("sales.listSmallBalances", {}, "user-admin", "GET");
    assert.equal(list.json.ok, true, JSON.stringify(list.json));
    assert.equal(list.json.value.rows.length, 1);
    assert.equal(list.json.value.rows[0].id, id);
    assert.ok(Math.abs(list.json.value.rows[0].balance - 0.01) < 0.0001);
    const done = await run("sales.settleSmallBalance", { invoiceId: id });
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.ok(done.json.value.jvNo, "the journal has its own JV number");
    assert.equal(Number((await booksQuery("select count(*) as n from receipts"))[0].n), receiptsBefore, "no receipt is made");
    assert.equal((await booksQuery("select next_receipt_no from settings where id = 'company'"))[0].next_receipt_no, nextRv, "the RV counter did not move");
    const v = (await booksQuery("select jv_no, source_type, narration from vouchers where id = $1", [done.json.value.id]))[0];
    assert.equal(v.jv_no, done.json.value.jvNo);
    assert.equal(v.source_type, "Manual");
    assert.equal(String(v.narration), "Round off");
    const lines = await booksQuery("select account_code, debit, credit, party_id from voucher_lines where voucher_id = $1 order by debit desc", [done.json.value.id]);
    assert.equal(lines.length, 2);
    assert.ok(Math.abs(Number(lines[0].debit) - 0.01) < 0.0001 && lines[1].party_id === "c1");
    const i = await inv(id);
    assert.equal(Number(i.balance), 0);
    assert.equal(i.status, "PAID");
    assert.equal(await cust(), 0);
    assert.equal(await trialBalanceIsZero(), true);
    const again = await run("sales.listSmallBalances", {}, "user-admin", "GET");
    assert.deepEqual(again.json.value.rows, []);
    // a second try and a big balance are refused
    const twice = await run("sales.settleSmallBalance", { invoiceId: id });
    assert.equal(twice.json.ok, false);
    const big = await run("sales.saveInvoice", invoice({ items: [{ ...line, unitPrice: 200, amount: 200, vatAmount: 10 }] }));
    const refused = await run("sales.settleSmallBalance", { invoiceId: big.json.value.id });
    assert.equal(refused.json.ok, false);
    assert.match(String(refused.json.error), /not a small balance/);
  });
});

// Fix 268 (the CS132 case): a journal had already cleared the customer's balance without marking the invoice, then "Settle now" took the
// same 0.01 off a customer at 0.00 and left them at -0.01. The customer's own balance must cover the amount.
test("Fix 268: a customer whose balance is already lower than the leftover is refused, named, and left untouched", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    await run("sales.saveReceipt", await receipt(id, PAYS));
    assert.equal(await cust(), 0.01);
    // a journal clears the customer's balance but does not mark the invoice
    await booksQuery("update customers set balance = 0 where id = 'c1'");
    const list = await run("sales.listSmallBalances", {}, "user-admin", "GET");
    assert.equal(list.json.ok, true, JSON.stringify(list.json));
    assert.equal(list.json.value.rows.length, 1);
    assert.equal(list.json.value.rows[0].blocked, true);
    assert.equal(list.json.value.rows[0].customerBalance, 0);
    const vouchersBefore = Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const refused = await run("sales.settleSmallBalance", { invoiceId: id });
    assert.equal(refused.json.ok, false);
    assert.match(String(refused.json.error), /Alpha Trading has a balance of 0\.00, which is lower than the 0\.01 left on/);
    assert.equal(await cust(), 0, "the customer is not pushed below zero");
    assert.equal(Number((await booksQuery("select count(*) as n from vouchers"))[0].n), vouchersBefore, "no journal was made");
    assert.equal(Number((await inv(id)).balance), 0.01, "the invoice is not marked paid");
    assert.equal(await trialBalanceIsZero(), true);
    // with the customer's balance back at 0.01 the same call works
    await booksQuery("update customers set balance = 0.01 where id = 'c1'");
    const ok = await run("sales.settleSmallBalance", { invoiceId: id });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    assert.equal(await cust(), 0);
    assert.equal((await inv(id)).status, "PAID");
  });
});

test("Fix 268: customers below zero that had a small balance settled are listed (read only)", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice());
    const id = saved.json.value.id;
    await run("sales.saveReceipt", await receipt(id, PAYS));
    const none = await run("sales.listSmallBalances", {}, "user-admin", "GET");
    assert.deepEqual(none.json.value.negatives, [], "no settlement yet, nobody listed");
    assert.equal((await run("sales.settleSmallBalance", { invoiceId: id })).json.ok, true);
    assert.deepEqual((await run("sales.listSmallBalances", {}, "user-admin", "GET")).json.value.negatives, [], "at zero is fine");
    await booksQuery("update customers set balance = -0.02 where id = 'c1'");
    const found = await run("sales.listSmallBalances", {}, "user-admin", "GET");
    assert.deepEqual(found.json.value.negatives, [{ id: "c1", code: "C-1", name: "Alpha Trading", balance: -0.02 }]);
    assert.equal(await cust(), -0.02, "listing changes nothing");
  });
});

test("Fix 268: the pure rule and the card", async () => {
  const sb = await import("../src/lib/small-balance.ts");
  assert.equal(sb.customerCoversSettle(0.01, 0.01), true);
  assert.equal(sb.customerCoversSettle(5, 0.01), true);
  assert.equal(sb.customerCoversSettle(0, 0.01), false);
  assert.equal(sb.customerCoversSettle(-4.99, 0.01), false);
  const card = fs.readFileSync(path.join(repo, "src/components/small-balance-card.tsx"), "utf8");
  assert.match(card, /found\.rows\.filter\(\(r\) => !r\.blocked\)/);
  assert.match(card, /found\.negatives/);
  assert.match(fs.readFileSync(path.join(repo, "src/lib/server/sales.ts"), "utf8"), /customerCoversSettle\(customerBalance, left\)\) throw new Error\(customerTooLowMessage/);
});

test("wiring: setting columns, Settings card, manifest", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  assert.match(read("migrations/0095_small_balance.sql"), /small_balance_settle boolean not null default false/);
  assert.match(read("src/lib/books-repair.ts"), /small_balance_limit double precision not null default 0\.05/);
  assert.match(read("src/lib/server/masters.ts"), /typeof data\.small_balance_settle === "boolean"/);
  assert.match(read("src/routes/_authed/settings.tsx"), /<SmallBalanceRows/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"sales\.listSmallBalances"/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"sales\.settleSmallBalance"/);
});
