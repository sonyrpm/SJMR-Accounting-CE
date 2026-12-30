// Fix 647-649: extra taxes on real documents, chosen accounts, draft / preview / activate. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix647-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix647-"));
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
const EXTRAS = { defaultRatePct: 10, extras: [{ name: "Levy", kind: "percent", value: 5, compound: true }, { name: "Excise", kind: "fixed", value: 2 }] };

test("Fix 647: an invoice with a compound levy and a fixed excise; a full credit note clears every account", async () => {
  await withGeneralBooks(async () => {
    const s = await setup(EXTRAS);
    assert.equal(s.json.ok, true, JSON.stringify(s.json));
    const rate = (await booksQuery("select id from tax_rates where rate = 10 and is_active"))[0];
    const inv = await sale("2026-11-05", { taxRateId: rate.id, items: [{ description: "Goods", quantity: 2, unitPrice: 50, amount: 100, vatAmount: 10, taxRateId: rate.id, taxPercent: 10 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    const row = (await booksQuery("select id, vat_amount::float8 v, total_amount::float8 t, gen_extra_tax from invoices"))[0];
    // VAT 10; Levy 5% of (100 + 10) = 5.50; Excise 2 x 2 = 4
    assert.deepEqual([row.v, row.t], [19.5, 119.5]);
    assert.deepEqual(JSON.parse(row.gen_extra_tax).map((x) => [x.name, x.amount]), [["Levy", 5.5], ["Excise", 4]]);
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [10, 5.5, 4]);
    const rep = (await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET")).json.value;
    assert.deepEqual(rep.parts.map((p) => [p.name, p.output]), [["VAT", 10], ["Levy", 5.5], ["Excise", 4]]);
    const cn = await run("sales.saveCreditNote", { customerId: "c1", invoiceId: row.id, creditDate: "2026-11-06", reason: "Returned", amount: 119.5, vatAmount: 19.5 });
    assert.equal(cn.json.ok, true, JSON.stringify(cn.json));
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [0, 0, 0]);
    // a bill: the same taxes go to their input accounts
    const b = await bill({ taxRateId: rate.id, items: [{ description: "Rent", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 10, taxRateId: rate.id, taxPercent: 10 }] });
    assert.equal(b.json.ok, true, JSON.stringify(b.json));
    assert.deepEqual([await bal("2010"), await bal("2021"), await bal("2022")], [-10, -5.5, -2]);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 648: a code used by a loan is refused and kept; another code is made as a tax account", async () => {
  await withGeneralBooks(async () => {
    await booksQuery("insert into accounts (id, code, name, type, is_active, report_group) values ('loan', '6021', 'Equipment loan', 'LIABILITY', true, 'liability.noncurrent.loans')");
    const r = await setup(EXTRAS);
    assert.equal(r.json.ok, false);
    assert.match(JSON.stringify(r.json), /6021 \(Equipment loan\) is already used for something else. Choose another account code for the output account of Levy/);
    assert.equal((await booksQuery("select name from accounts where code = '6021'"))[0].name, "Equipment loan");
    const ok = await setup({ ...EXTRAS, extras: [{ ...EXTRAS.extras[0], output: "6031" }, EXTRAS.extras[1]] });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    const made = (await booksQuery("select name, type, report_group from accounts where code = '6031'"))[0];
    assert.deepEqual([made.name, made.type, made.report_group], ["Output Levy", "LIABILITY", "liability.current.tax"]);
  });
});

test("Fix 649: a draft is kept unchecked and not active; activate ends the draft", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    const draft = JSON.stringify({ ...ON, defaultRatePct: "", extras: [{ name: "", kind: "percent" }] });
    const saved = await run("general-tax.saveGeneralTaxDraft", { draft });
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const state = (await run("general-tax.getGeneralTax", {}, "user-admin", "GET")).json.value;
    assert.equal(state.draft, draft);
    assert.equal(state.value.defaultRatePct, 16, "the active setup is unchanged");
    assert.equal((await setup(EXTRAS)).json.ok, true);
    const after = (await run("general-tax.getGeneralTax", {}, "user-admin", "GET")).json.value;
    assert.equal(after.draft, "");
    const audit = (await booksQuery("select action from audit_logs where action like 'GENERAL_TAX%' order by created_at")).map((r) => r.action);
    assert.deepEqual(audit.slice(-2), ["GENERAL_TAX_DRAFT", "GENERAL_TAX_SETUP"]);
  });
});
