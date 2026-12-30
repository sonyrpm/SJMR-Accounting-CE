// Fix 644: the tax report keeps the split by part after the setup changed; a taxed invoice saved before the tax was switched off. Real books server, real bundle, real handlers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { assertBackupCountry as serverAssert } from "./books-server.mjs";
import { assertBackupCountry, backupCountryOf, backupHeaderFor } from "../src/lib/tax/backup-country.ts";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix644-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix644-"));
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


test("Fix 644: the split by part stays in the tax report after the parts are removed or the tax is switched off", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] })).json.ok, true);
    assert.equal((await sale("2026-11-05", { items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 160 }] })).json.ok, true);
    const report = async () => (await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET")).json.value;
    const before = await report();
    assert.deepEqual(before.parts.map((p) => [p.name, p.output]), [["State", 96], ["Federal", 64]]);
    assert.equal((await setup({ parts: [] })).json.ok, true);
    const after = await report();
    assert.deepEqual(after.parts.map((p) => [p.name, p.output]), [["VAT - State", 96], ["VAT - Federal", 64]], "named by their accounts");
    assert.equal(after.totals.outputTax, 160);
    assert.equal((await setup({ taxOn: false, defaultRatePct: 0 })).json.ok, true);
    const off = await report();
    assert.equal(off.totals.outputTax, 160, "the tax of the earlier period is still in the report");
    assert.equal(off.parts.length, 2);
  });
});

const genFile = (countryCode, header = true) => ({
  ...(header ? { country_code: "GEN", tax_regime: "GEN" } : {}),
  tables: { settings: [{ id: "company", country_code: "GEN", tax_regime: "GEN", ...(countryCode ? { general_tax: JSON.stringify({ taxOn: false, countryCode }) } : {}) }] },
});

test("Fix 644: a Kenyan General backup is refused in a Ugandan General company; same country, older backups and unknown target pass", () => {
  const cases = [
    [genFile("KE"), { code: "GEN", regime: "GEN", jurisdiction: "UG" }, false],
    [genFile("KE", false), { code: "GEN", regime: "GEN", jurisdiction: "UG" }, false],
    [genFile("KE"), { code: "GEN", regime: "GEN", jurisdiction: "KE" }, true],
    [genFile(null), { code: "GEN", regime: "GEN", jurisdiction: "UG" }, true],
    [genFile("KE"), { code: "GEN", regime: "GEN" }, true],
    [genFile("KE"), { code: "AE", regime: "AE" }, false],
  ];
  for (const [file, open, ok] of cases) {
    const a = (() => { try { assertBackupCountry(file, open); return "ok"; } catch (e) { return e.message; } })();
    const b = (() => { try { serverAssert(file, open); return "ok"; } catch (e) { return e.message; } })();
    assert.equal(b, a, JSON.stringify(open));
    assert.equal(a === "ok", ok, JSON.stringify([open, a]));
  }
  assert.match((() => { try { assertBackupCountry(genFile("KE"), { code: "GEN", regime: "GEN", jurisdiction: "UG" }); return ""; } catch (e) { return e.message; } })(), /General \(KE\).*General \(UG\)/);
  assert.equal(backupHeaderFor({ code: "GEN", regime: "GEN", jurisdiction: "ke" }).jurisdiction, "KE");
  assert.equal(backupCountryOf({ country_code: "GEN", tax_regime: "GEN", jurisdiction: "TZ", tables: { settings: [] } }).jurisdiction, "TZ");
});

