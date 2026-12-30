// Fix 654: General reverse-charge returns, net by authority with notes, the report read from posting history. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix654-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix654-"));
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

const tbZero = async () => { const r = (await booksQuery("select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from voucher_lines"))[0]; return Math.abs(Number(r.d) - Number(r.c)) < 0.005; };
const sale = (date, extra = {}) => run("sales.saveInvoice", { customerId: "c1", invoiceDate: date, paymentMethod: "CREDIT", items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 50 }], ...extra });


const ON = { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 16 };
const setup = (patch) => run("general-tax.saveGeneralTax", { ...ON, ...patch });
const bill = (extra = {}) => run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: `B-${Math.random().toString(36).slice(2, 7)}`, purchaseDate: "2026-11-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 1000, amount: 1000, vatAmount: 160 }], ...extra });



const bal = async (code) => { const r = (await booksQuery("select coalesce(sum(l.debit),0)::float8 d, coalesce(sum(l.credit),0)::float8 c from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0]; return Math.round((Number(r.c) - Number(r.d)) * 100) / 100; };
const expenseNet = async () => { const r = (await booksQuery("select coalesce(sum(l.debit),0)::float8 d, coalesce(sum(l.credit),0)::float8 c from voucher_lines l join accounts a on a.id = l.account_id where a.type = 'EXPENSE'"))[0]; return Math.round((Number(r.d) - Number(r.c)) * 100) / 100; };
const report = async (from = "2026-11-01", to = "2026-11-30") => (await run("general-tax.generalTaxReport", { from, to }, "user-admin", "GET")).json.value;
const RC = { inputRecovery: "partial", recoverPct: 40, reverseCharge: true, rates: [{ name: "", pct: 10 }] };

test("Fix 654: a reverse-charge return reverses output, recovered input and the cost part, in parts and in full", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup(RC)).json.ok, true);
    const b = await bill({ vatKind: "REVERSE", reverseRatePct: 10, items: [{ description: "Design", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 0 }] });
    assert.equal(b.json.ok, true, JSON.stringify(b.json));
    assert.deepEqual([await bal("6014"), await bal("2010"), await expenseNet(), await bal("5000")], [10, -4, 106, 100]);
    const purchaseId = (await booksQuery("select id from purchases"))[0].id;
    // first half in November
    const d1 = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId, debitDate: "2026-11-10", reason: "Part returned", amount: 50, vatAmount: 0 });
    assert.equal(d1.json.ok, true, JSON.stringify(d1.json));
    assert.deepEqual([await bal("6014"), await bal("2010"), await expenseNet(), await bal("5000")], [5, -2, 53, 50]);
    let rep = await report();
    assert.equal(rep.totals.payable, 3, "November: 10 - 4 output / input, less half of each");
    // the setup changes before the rest comes back: the bill's own share still applies
    assert.equal((await setup({ ...RC, recoverPct: 75 })).json.ok, true);
    const d2 = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId, debitDate: "2026-12-02", reason: "Rest returned", amount: 50, vatAmount: 0 });
    assert.equal(d2.json.ok, true, JSON.stringify(d2.json));
    assert.deepEqual([await bal("6014"), await bal("2010"), await expenseNet(), await bal("5000")], [0, 0, 0, 0], "nothing left after the full return");
    rep = await report("2026-12-01", "2026-12-31");
    assert.equal(rep.totals.payable, -3, "December takes back the November net");
    rep = await report("2026-11-01", "2026-12-31");
    assert.deepEqual([rep.totals.reverseCharge, rep.totals.reverseInput, rep.totals.payable], [0, 0, 0]);
    assert.equal(rep.reconcile.otherOutput, 0);
    assert.deepEqual(rep.reconcile.docs, [], "every document moved the tax accounts by its own tax");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 654: the net by authority counts credit notes under the invoice's authority", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    await booksQuery("update tax_rates set code = 'VAT', authority = 'National Revenue' where rate = 16");
    const rate = (await booksQuery("select id from tax_rates where rate = 16 and is_active"))[0];
    const inv = await sale("2026-11-05", { taxRateId: rate.id, items: [{ description: "Goods", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 16, taxRateId: rate.id, taxPercent: 16 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    const invoiceId = (await booksQuery("select id from invoices"))[0].id;
    let rep = await report();
    assert.deepEqual(rep.byAuthority.map((a) => [a.authority, a.output, a.net]), [["National Revenue", 16, 16]]);
    // the credit comes in December: November keeps 16, December shows -16 under the same authority
    const cn = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-12-03", reason: "Returned", amount: 116, vatAmount: 16 });
    assert.equal(cn.json.ok, true, JSON.stringify(cn.json));
    rep = await report();
    assert.deepEqual(rep.byAuthority.map((a) => [a.authority, a.net]), [["National Revenue", 16]]);
    rep = await report("2026-12-01", "2026-12-31");
    assert.deepEqual(rep.byAuthority.map((a) => [a.authority, a.output, a.net]), [["National Revenue", -16, -16]]);
    rep = await report("2026-11-01", "2026-12-31");
    assert.deepEqual(rep.byAuthority.map((a) => [a.authority, a.net]), [["National Revenue", 0]]);
    assert.equal(rep.totals.payable, 0);
  });
});

test("Fix 654: extra taxes keep their own rate rows, and removing them from the setup changes no old period", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ defaultRatePct: 10, extras: [{ name: "Levy", kind: "percent", value: 5, compound: true }, { name: "Excise", kind: "fixed", value: 2 }] })).json.ok, true);
    const rate = (await booksQuery("select id from tax_rates where rate = 10 and is_active"))[0];
    const inv = await sale("2026-11-05", { taxRateId: rate.id, items: [{ description: "Goods", quantity: 2, unitPrice: 50, amount: 100, vatAmount: 10, taxRateId: rate.id, taxPercent: 10 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    const shape = (rep) => ({
      rates: rep.outputByRate.map((r) => [r.name || `${r.ratePct}`, r.taxable, r.tax]),
      parts: rep.parts.map((p) => [p.name, p.output]),
      led: [rep.reconcile.ledgerOutput, rep.reconcile.reportOutput, rep.reconcile.otherOutput],
      total: rep.totals.outputTax,
    });
    const before = shape(await report());
    assert.deepEqual(before.rates, [["10", 100, 10], ["Levy", 110, 5.5], ["Excise", 100, 4]], "each tax on its own row");
    assert.equal(before.total, 19.5);
    assert.deepEqual(before.led, [19.5, 19.5, 0]);
    assert.equal((await setup({ defaultRatePct: 10, extras: [] })).json.ok, true);
    assert.deepEqual(shape(await report()), before, "the old period reads the same after the extra taxes were removed");
  });
});
