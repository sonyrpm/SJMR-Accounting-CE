// Fix 643: more tax rates in the General tax setup. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix643-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix643-"));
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


test("Fix 643: saving the setup adds the more rates to the rate list, once; they can be used on an invoice", async () => {
  await withGeneralBooks(async () => {
    const r = await setup({ rates: [{ name: "Reduced", pct: 8 }, { name: "", pct: 2.5 }] });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal((await setup({ countryCode: "ZZ", countryName: "None" })).json.ok, false, "the country is fixed once saved");
    assert.equal((await setup({ rates: [{ name: "Reduced", pct: 8 }, { name: "", pct: 2.5 }] })).json.ok, true, "saved again");
    const rows = await booksQuery("select id, name, rate::float8 as rate from tax_rates where is_active order by rate desc, name");
    assert.deepEqual(rows.map((x) => [x.name, x.rate]), [["VAT@16%", 16], ["Reduced", 8], ["VAT@2.5%", 2.5], ["Exempt", 0], ["VAT 0%", 0]]);
    const reduced = rows.find((x) => x.rate === 8);
    const inv = await sale("2026-11-05", { taxRateId: reduced.id, items: [{ description: "Books", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 8, taxRateId: reduced.id, taxPercent: 8 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    assert.equal(Number((await booksQuery("select vat_amount from invoices"))[0].vat_amount), 8);
    assert.equal(await tbZero(), true);
  });
});
