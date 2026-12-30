// Fix 640: General country documents: the tax in parts, reverse charge, input tax not recoverable. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix640-bundle-"));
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

const GENERAL_OFF = { taxOn: false, taxName: "VAT", taxIdLabel: "TIN", countryName: "Kenya", countryCode: "KE", pricesIncl: false, defaultRatePct: 0 };

async function withGeneralBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix640-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Nairobi Traders') on conflict (id) do nothing");
    await booksQuery("update settings set country_code = 'GEN', tax_regime = 'GEN', currency = 'KES', currency_decimals = 2, vat_rate = 0 where id = 'company'");
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    const auth = await import("../src/lib/ensure-auth.ts");
    const { GEN_SEED } = await import("../src/lib/tax/packs/gen/seed.ts");
    await auth.seedCoa(booksSql(), GEN_SEED.chart);
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    // a UAE rate written before the country was known (as at creation) is removed by the setup
    await (await import("../src/lib/tax-schema.ts")).ensureTaxRates(booksSql());
    await booksQuery("insert into tax_rates (id, name, rate, is_default, is_active) values ('tax-vat5', 'VAT@5%', 5, true, true) on conflict (id) do nothing");
    await (await import("../src/lib/general-tax-setup.ts")).writeGeneralSetup(booksSql(), GENERAL_OFF, { creating: true });
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const taxLines = async (code) => (await booksQuery("select l.debit, l.credit, l.narration from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code])).map((r) => ({ debit: Number(r.debit), credit: Number(r.credit), narration: r.narration }));
const tbZero = async () => { const r = (await booksQuery("select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from voucher_lines"))[0]; return Math.abs(Number(r.d) - Number(r.c)) < 0.005; };
const sale = (date, extra = {}) => run("sales.saveInvoice", { customerId: "c1", invoiceDate: date, paymentMethod: "CREDIT", items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 50 }], ...extra });


const ON = { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 16 };
const setup = (patch) => run("general-tax.saveGeneralTax", { ...ON, ...patch });
const bill = (extra = {}) => run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: `B-${Math.random().toString(36).slice(2, 7)}`, purchaseDate: "2026-11-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 1000, amount: 1000, vatAmount: 160 }], ...extra });
const sumOf = (rows, side) => Math.round(rows.reduce((a, r) => a + r[side], 0) * 100) / 100;

test("Fix 640: a tax in two parts posts each part on its own accounts, on invoices, bills and credit notes", async () => {
  await withGeneralBooks(async () => {
    const saved = await setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] });
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const names = Object.fromEntries((await booksQuery("select code, name, type from accounts where code in ('6014','6016','2010','2011')")).map((r) => [r.code, `${r.type} ${r.name}`]));
    assert.deepEqual(names, { "6014": "LIABILITY Output VAT - State", "6016": "LIABILITY Output VAT - Federal", "2010": "ASSET Input VAT - State (recoverable)", "2011": "ASSET Input VAT - Federal (recoverable)" });
    const inv = await sale("2026-11-05", { items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 160 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    assert.deepEqual((await taxLines("6014")).map((r) => [r.credit, r.narration]), [[96, "Output VAT (State)"]]);
    assert.deepEqual((await taxLines("6016")).map((r) => [r.credit, r.narration]), [[64, "Output VAT (Federal)"]]);
    const b = await bill();
    assert.equal(b.json.ok, true, JSON.stringify(b.json));
    assert.deepEqual((await taxLines("2010")).map((r) => r.debit), [96]);
    assert.deepEqual((await taxLines("2011")).map((r) => r.debit), [64]);
    const invoiceId = (await booksQuery("select id from invoices"))[0].id;
    const note = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-11-06", reason: "Price correction", amount: 116, vatAmount: 16 });
    assert.equal(note.json.ok, true, JSON.stringify(note.json));
    assert.deepEqual((await taxLines("6014")).map((r) => r.debit).filter(Boolean), [9.6]);
    assert.deepEqual((await taxLines("6016")).map((r) => r.debit).filter(Boolean), [6.4]);
    // a small amount over three parts: the minor units add up exactly
    const three = await setup({ parts: [{ name: "State", sharePct: 33.33 }, { name: "Federal", sharePct: 33.33 }, { name: "City", sharePct: 33.34 }] });
    assert.equal(three.json.ok, true, JSON.stringify(three.json));
    const small = await sale("2026-11-07", { items: [{ description: "Pen", quantity: 1, unitPrice: 0.5, amount: 0.5, vatAmount: 0.08 }] });
    assert.equal(small.json.ok, true, JSON.stringify(small.json));
    const vat = Number((await booksQuery("select vat_amount from invoices where invoice_date = '2026-11-07'"))[0].vat_amount);
    const voucherId = (await booksQuery("select journal_id from invoices where invoice_date = '2026-11-07'"))[0].journal_id;
    const parts = await booksQuery("select a.code, l.credit from voucher_lines l join accounts a on a.id = l.account_id where l.voucher_id = $1 and a.code in ('6014','6016','6017')", [voucherId]);
    assert.equal(Math.round(parts.reduce((a, r) => a + Number(r.credit), 0) * 100) / 100, vat);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 640: reverse charge only when the setup allows it; then the bill charges both input and output tax", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    const refused = await bill({ vatKind: "REVERSE", reverseRatePct: 16 });
    assert.equal(refused.json.ok, false);
    assert.match(JSON.stringify(refused.json), /Reverse charge is not switched on/);
    assert.equal(Number((await booksQuery("select count(*)::int n from purchases"))[0].n), 0, "nothing saved");
    assert.equal((await setup({ reverseCharge: true })).json.ok, true);
    const rc = await bill({ vatKind: "REVERSE", reverseRatePct: 16, items: [{ description: "Rent", quantity: 1, unitPrice: 1000, amount: 1000, vatAmount: 0 }] });
    assert.equal(rc.json.ok, true, JSON.stringify(rc.json));
    const row = (await booksQuery("select vat_kind, vat_amount, total_amount from purchases"))[0];
    assert.equal(String(row.vat_kind).toUpperCase(), "REVERSE");
    assert.equal(Number(row.vat_amount), 160);
    assert.equal(Number(row.total_amount), 1000, "the supplier is owed the price only");
    assert.deepEqual((await taxLines("2010")).map((r) => r.debit), [160]);
    assert.deepEqual((await taxLines("6014")).map((r) => r.credit), [160]);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 640: input tax never recoverable goes into the cost; chosen per bill follows the bill", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ inputRecovery: "no" })).json.ok, true);
    const b1 = await bill();
    assert.equal(b1.json.ok, true, JSON.stringify(b1.json));
    assert.deepEqual(await taxLines("2010"), [], "no input tax");
    const p1 = (await booksQuery("select id, itc_blocked, vat_amount, total_amount from purchases"))[0];
    assert.equal(p1.itc_blocked, true);
    assert.equal(Number(p1.vat_amount), 160, "the bill still shows the supplier's tax");
    const exp = await booksQuery("select sum(l.debit) d from voucher_lines l join accounts a on a.id = l.account_id join vouchers v on v.id = l.voucher_id where v.source_id = $1 and a.type = 'EXPENSE'", [p1.id]);
    assert.equal(Number(exp[0].d), 1160, "price + tax are the cost");
    const rows = await booksQuery("select recoverable from document_tax where doc_type = 'purchase' and doc_id = $1 and line_id is null", [p1.id]);
    assert.ok(rows.length && rows.every((r) => r.recoverable === false), JSON.stringify(rows));
    assert.equal((await setup({ inputRecovery: "bill" })).json.ok, true);
    const b2 = await bill({ itcBlocked: true });
    const b3 = await bill({ itcBlocked: false });
    assert.equal(b2.json.ok && b3.json.ok, true, JSON.stringify([b2.json, b3.json]));
    const flags = (await booksQuery("select itc_blocked from purchases order by created_at")).map((r) => r.itc_blocked === true);
    assert.deepEqual(flags, [true, true, false]);
    assert.deepEqual((await taxLines("2010")).map((r) => r.debit), [160], "only the recoverable bill posts input tax");
    assert.equal((await setup({ inputRecovery: "yes" })).json.ok, true);
    const b4 = await bill({ itcBlocked: true });
    assert.equal(b4.json.ok, true);
    assert.equal((await booksQuery("select itc_blocked from purchases order by created_at"))[3].itc_blocked, false, "recoverable: a bill cannot block it");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 640: a bad split is refused", async () => {
  await withGeneralBooks(async () => {
    for (const parts of [[{ name: "State", sharePct: 100 }], [{ name: "State", sharePct: 50 }, { name: "Federal", sharePct: 40 }], [{ name: "State", sharePct: 50 }, { name: "state", sharePct: 50 }], [{ name: "", sharePct: 50 }, { name: "Federal", sharePct: 50 }]]) {
      const r = await setup({ parts });
      assert.equal(r.json.ok, false, JSON.stringify(parts));
    }
    assert.equal(Number((await booksQuery("select count(*)::int n from accounts where code = '6016'"))[0].n), 0, "no part accounts made");
  });
});
