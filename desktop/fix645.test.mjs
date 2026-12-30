// Fix 645: input tax partly recovered (a fixed %), also on reverse charge; notes and the tax report follow. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix645-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix645-"));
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


const lineSum = async (code) => { const r = (await booksQuery("select coalesce(sum(l.debit),0)::float8 d, coalesce(sum(l.credit),0)::float8 c from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0]; return Math.round((Number(r.d) - Number(r.c)) * 100) / 100; };
const expenseDebit = async () => Math.round(Number((await booksQuery("select coalesce(sum(l.debit),0)::float8 d from voucher_lines l join accounts a on a.id = l.account_id where a.type = 'EXPENSE'"))[0].d) * 100) / 100;
const PARTIAL = { inputRecovery: "partial", recoverPct: 40, reverseCharge: true, rates: [{ name: "", pct: 10 }] };

test("Fix 645: reverse charge on 100.00 at 10% with 40% recovered (the brief's example)", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup(PARTIAL)).json.ok, true);
    const r = await bill({ vatKind: "REVERSE", reverseRatePct: 10, items: [{ description: "Design", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 0 }] });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(await expenseDebit(), 106, "expense 100 + 6 not recovered");
    assert.equal(await lineSum("2010"), 4, "input tax 4");
    assert.equal(await lineSum("6014"), -10, "output tax 10");
    assert.equal(await lineSum("5000"), -100, "supplier 100");
    assert.equal(Number((await booksQuery("select itc_recover_pct::float8 p from purchases"))[0].p), 40);
    assert.equal(await tbZero(), true);
    const rep = (await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET")).json.value;
    assert.deepEqual([rep.totals.reverseCharge, rep.totals.reverseInput, rep.totals.notRecoverable, rep.totals.payable], [10, 4, 6, 6]);
  });
});

test("Fix 645: a standard bill recovers 40%; its debit note gives back the same shares", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup(PARTIAL)).json.ok, true);
    const b = await bill();
    assert.equal(b.json.ok, true, JSON.stringify(b.json));
    assert.equal(await lineSum("2010"), 64);
    assert.equal(await expenseDebit(), 1096);
    assert.equal(await lineSum("5000"), -1160, "supplier owed the full bill");
    const rep = (await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET")).json.value;
    assert.deepEqual([rep.totals.inputTax, rep.totals.notRecoverable], [64, 96]);
    assert.deepEqual(rep.inputByRate.map((x) => [x.ratePct, x.category, x.taxable, x.tax]), [[16, "standard", 1000, 64]]);
    const purchaseId = (await booksQuery("select id from purchases"))[0].id;
    const dn = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId, debitDate: "2026-11-06", reason: "Returned", amount: 1160, vatAmount: 160 });
    assert.equal(dn.json.ok, true, JSON.stringify(dn.json));
    assert.deepEqual([await lineSum("2010"), await lineSum("5000")], [0, 0], "input tax and supplier back to zero");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 645: the setup checks the recovered share", async () => {
  await withGeneralBooks(async () => {
    for (const recoverPct of [0, 100, 101, 12.345, ""]) {
      const r = await setup({ inputRecovery: "partial", recoverPct });
      assert.equal(r.json.ok, false, String(recoverPct));
    }
  });
});
