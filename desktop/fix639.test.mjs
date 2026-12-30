// Fix 639: General country (any country): a company with no tax, then the tax switched on. Real books server, real bundle, real handlers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { moduleAllowed } from "./licence-modules.mjs";
import { moduleInLicence, setLicensedModules } from "../src/lib/module-flags.ts";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix639-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix639-"));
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

test("Fix 639: a General company with no tax saves every document with no tax, whatever the screen sends", async () => {
  await withGeneralBooks(async () => {
    const rates = await run("tax-rates.listTaxRates", {}, "user-admin", "GET");
    assert.deepEqual(rates.json.value, [], "no UAE rates in a General company with no tax");
    const inv = await sale("2026-11-01", { taxRateId: "tax-vat5", vatKind: "STANDARD" });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    const row = (await booksQuery("select vat_amount, total_amount, vat_kind, tax_rate_id from invoices"))[0];
    assert.equal(Number(row.vat_amount), 0);
    assert.equal(Number(row.total_amount), 1000);
    assert.equal(String(row.vat_kind).toUpperCase(), "EXEMPT");
    assert.equal(row.tax_rate_id, null);
    assert.equal(Number((await booksQuery("select coalesce(sum(vat_amount),0) v from invoice_items"))[0].v), 0, "no line tax");
    assert.deepEqual(await taxLines("6014"), [], "nothing posted to the output tax account");
    const bill = await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-11-02", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 400, amount: 400, vatAmount: 20 }] });
    assert.equal(bill.json.ok, true, JSON.stringify(bill.json));
    assert.equal(Number((await booksQuery("select vat_amount from purchases"))[0].vat_amount), 0);
    assert.deepEqual(await taxLines("2010"), [], "nothing posted to the input tax account");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 639: switching the tax on adds the company's own rate; new documents get it, saved ones keep no tax; country is fixed", async () => {
  await withGeneralBooks(async () => {
    const first = await sale("2026-11-01");
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    const on = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "KRA PIN", defaultRatePct: 16 });
    assert.equal(on.json.ok, true, JSON.stringify(on.json));
    assert.equal(on.json.value.value.taxOn, true);
    assert.equal(on.json.value.documents, 1);
    const rates = (await booksQuery("select name, rate, is_default from tax_rates order by rate desc")).map((r) => [r.name, Number(r.rate), r.is_default]);
    assert.deepEqual(rates[0], ["VAT@16%", 16, true]);
    assert.equal(rates.length, 3, "the usual rate, Exempt and 0%");
    const second = await sale("2026-11-05", { items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 160 }] });
    assert.equal(second.json.ok, true, JSON.stringify(second.json));
    const rows = (await booksQuery("select invoice_date::text d, vat_amount, total_amount from invoices order by invoice_date")).map((r) => [r.d, Number(r.vat_amount), Number(r.total_amount)]);
    assert.deepEqual(rows, [["2026-11-01", 0, 1000], ["2026-11-05", 160, 1160]]);
    const out = await taxLines("6014");
    assert.equal(out.length, 1);
    assert.equal(out[0].credit, 160);
    assert.equal(out[0].narration, "Output VAT", "the company's own tax name, no fixed 5%");
    assert.equal(await tbZero(), true);
    const moved = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, countryName: "Uganda", countryCode: "UG", taxOn: true, taxName: "VAT", taxIdLabel: "KRA PIN", defaultRatePct: 16 });
    assert.equal(moved.json.ok, false);
    assert.match(String(moved.json.error || moved.json.message || JSON.stringify(moved.json)), /fixed when it is created/);
    const audit = (await booksQuery("select notes from audit_logs where action = 'GENERAL_TAX_SETUP'")).map((r) => r.notes);
    assert.equal(audit.length, 1);
    assert.match(audit[0], /tax off -> VAT on, usual rate 16%/);
  });
});

test("Fix 639: a General company with tax on refuses a bad setup; a UAE company cannot use the card", async () => {
  await withGeneralBooks(async () => {
    const bad = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, taxOn: true, taxName: "", taxIdLabel: "TIN", defaultRatePct: 16 });
    assert.equal(bad.json.ok, false);
    const zero = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 0 });
    assert.equal(zero.json.ok, false);
    await booksQuery("update settings set tax_regime = 'AE', country_code = 'AE' where id = 'company'");
    const state = await run("general-tax.getGeneralTax", {}, "user-admin", "GET");
    assert.equal(state.json.value.general, false);
    const ae = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, taxOn: true, defaultRatePct: 5 });
    assert.equal(ae.json.ok, false);
  });
});

test("licence: countryGEN is on for older lists (no V7 mark), off when a V7 list leaves it out; app and books server agree", () => {
  const cases = [null, ["invoices"], ["invoices", "licenceV2", "licenceV6"], ["invoices", "licenceV7"], ["countryGEN", "licenceV7"]];
  const want = [true, true, true, false, true];
  cases.forEach((list, i) => {
    setLicensedModules(list);
    assert.equal(moduleInLicence("countryGEN"), want[i], JSON.stringify(list));
    assert.equal(moduleAllowed({ modules: list }, "countryGEN"), want[i], JSON.stringify(list));
  });
  setLicensedModules(null);
});
