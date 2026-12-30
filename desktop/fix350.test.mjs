// Fix 350: a NEW invoice / purchase bill paid by cheque (PDC) is saved as a credit document AND the real Receipt / Payment voucher by
// cheque is made in the same save. Real books server, real bundle, real handlers (same harness as server-fns-host.test.mjs).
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix350-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix350-"));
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
    await booksQuery("insert into inventory_categories (id, name) values ('cat1', 'Goods') on conflict do nothing").catch(() => {});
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


const stockOf = async (name) => Number((await booksQuery("select stock_qty from items where name = $1", [name]))[0].stock_qty);
const glNet = async (code) => Number((await booksQuery("select coalesce(sum(l.debit),0) - coalesce(sum(l.credit),0) as b from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0].b);
const tbZero = async () => { const r = (await booksQuery("select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from voucher_lines"))[0]; return Math.abs(Number(r.d) - Number(r.c)) < 0.005; };

async function setup() {
  await run("masters.saveItem", { name: "Probe", unit: "NOS", item_kind: "INVENTORY", stock_qty: 0 }); // makes the item catalog and its categories
  const cat = (await booksQuery("select id from inventory_categories order by name limit 1"))[0];
  const ids = {};
  for (const [name, price, cost] of [["Pen box", 100, 60], ["Rice bag", 120, 80]]) {
    const r = await run("masters.saveItem", { name, unit: "NOS", item_kind: "INVENTORY", category_id: cat && cat.id, unit_price: price, cost_price: cost, stock_qty: 0, min_stock: 0, is_active: true });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    ids[name] = r.json.value.id || r.json.value;
  }
  const bill = await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-10-01", paymentMethod: "CREDIT", chargeType: "STOCK", items: [
    { itemId: ids["Pen box"], description: "Pen box", quantity: 100, unitPrice: 60, amount: 6000, vatAmount: 300 },
    { itemId: ids["Rice bag"], description: "Rice bag", quantity: 200, unitPrice: 80, amount: 16000, vatAmount: 800 },
  ] });
  assert.equal(bill.json.ok, true, JSON.stringify(bill.json));
  const sale = await run("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-10-05", paymentMethod: "CREDIT", items: [
    { itemId: ids["Pen box"], description: "Pen box", quantity: 10, unitPrice: 100, amount: 1000, vatAmount: 50 },
    { itemId: ids["Rice bag"], description: "Rice bag", quantity: 50, unitPrice: 120, amount: 6000, vatAmount: 300 },
  ] });
  assert.equal(sale.json.ok, true, JSON.stringify(sale.json));
  return { ids, billId: bill.json.value.id, invoiceId: sale.json.value.id };
}

test("Fix 350: an amount-only credit note (price correction) puts no stock back and reverses no cost; a note with returned items still does", async () => {
  await withBooks(async () => {
    const { ids, invoiceId } = await setup();
    assert.equal(await stockOf("Pen box"), 90);
    const cogsBefore = await glNet("12000");
    const priceNote = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-10-06", reason: "Price correction", amount: 210, vatAmount: 10 });
    assert.equal(priceNote.json.ok, true, JSON.stringify(priceNote.json));
    assert.equal(await stockOf("Pen box"), 90, "pen stock unchanged");
    assert.equal(await stockOf("Rice bag"), 150, "rice stock unchanged");
    assert.equal(Number((await booksQuery("select count(*) n from stock_movements where source_type = 'Credit note'"))[0].n), 0, "no stock movement");
    assert.equal(await glNet("12000"), cogsBefore, "cost of sales not reversed");
    assert.equal(await tbZero(), true);
    // control: returning an item still restocks it and reverses its cost
    const itemNote = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-10-07", reason: "Returned", amount: 105, vatAmount: 5, items: [{ itemId: ids["Pen box"], description: "Pen box", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 }] });
    assert.equal(itemNote.json.ok, true, JSON.stringify(itemNote.json));
    assert.equal(await stockOf("Pen box"), 91);
    assert.ok(await glNet("12000") < cogsBefore, "cost of the returned pen is reversed");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 350: a debit note with returned items takes exactly those items out of stock (not the last bill line)", async () => {
  await withBooks(async () => {
    const { ids, billId } = await setup();
    const invBefore = await glNet("3000");
    const dn = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: billId, debitDate: "2026-10-08", reason: "Damaged pens", amount: 630, vatAmount: 30, items: [{ itemId: ids["Pen box"], description: "Pen box", quantity: 10, unitPrice: 60, amount: 600, vatAmount: 30 }] });
    assert.equal(dn.json.ok, true, JSON.stringify(dn.json));
    assert.equal(await stockOf("Pen box"), 80, "10 pens left stock");
    assert.equal(await stockOf("Rice bag"), 150, "rice untouched");
    assert.equal(Math.round((invBefore - await glNet("3000")) * 100) / 100, 600, "inventory credited with the cost of the 10 pens");
    assert.equal(await tbZero(), true);
    const tooMany = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: billId, debitDate: "2026-10-09", reason: "x", amount: 6300, vatAmount: 300, items: [{ itemId: ids["Pen box"], description: "Pen box", quantity: 100, unitPrice: 60, amount: 6000, vatAmount: 300 }] });
    assert.equal(tooMany.json.ok, false, "more than is left on the bill is refused");
    assert.equal(await stockOf("Pen box"), 80, "a refused note changes nothing");
  });
});

test("Fix 350: an amount-only debit note on a stock bill is a price correction: no stock moves, inventory untouched, value to Purchase Returns", async () => {
  await withBooks(async () => {
    const { billId } = await setup();
    const invBefore = await glNet("3000");
    const returnsBefore = await glNet("12002");
    const dn = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: billId, debitDate: "2026-10-08", reason: "Price difference", amount: 105, vatAmount: 5 });
    assert.equal(dn.json.ok, true, JSON.stringify(dn.json));
    assert.equal(await stockOf("Pen box"), 90);
    assert.equal(await stockOf("Rice bag"), 150);
    assert.equal(Number((await booksQuery("select count(*) n from stock_movements where source_type = 'Debit note'"))[0].n), 0, "no stock movement");
    assert.equal(await glNet("3000"), invBefore, "inventory ledger unchanged");
    assert.equal(Math.round((returnsBefore - await glNet("12002")) * 100) / 100, 100, "the net value goes to Purchase Returns");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 350: wiring: the debit note form sends the returned lines only while the amount is exactly those lines", async () => {
  const fs = await import("node:fs");
  const form = fs.readFileSync(path.join(repo, "src/routes/_authed/debit-notes/index.tsx"), "utf8");
  assert.match(form, /\.\.\.\(byLines \? \{ items: returnLines \} : \{\}\)/);
  const stock = fs.readFileSync(path.join(repo, "src/lib/stock.ts"), "utf8");
  assert.match(stock, /explicit\?: Array<\{ itemId: string; quantity: number \}>/);
  const sales = fs.readFileSync(path.join(repo, "src/lib/server/sales.ts"), "utf8");
  assert.doesNotMatch(sales, /explicit\.length \|\| !lines\.some/);
});
