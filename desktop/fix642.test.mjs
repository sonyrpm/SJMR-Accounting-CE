// Fix 642: General country audit: note tax follows its document, no account taken over, reverse charge vs never recoverable, report only posted documents. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix642-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix642-"));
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


const balance = async (code) => { const r = (await booksQuery("select coalesce(sum(l.debit),0)::float8 d, coalesce(sum(l.credit),0)::float8 c from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0]; return Math.round((Number(r.c) - Number(r.d)) * 100) / 100; };

test("Fix 642: credit notes reverse the tax on the accounts the invoice used, also after the split was changed", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] })).json.ok, true);
    const inv = await sale("2026-11-05", { items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 160 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    assert.deepEqual([await balance("6014"), await balance("6016")], [96, 64]);
    // the split is switched off after the invoice
    assert.equal((await setup({ parts: [] })).json.ok, true);
    const invoiceId = (await booksQuery("select id from invoices"))[0].id;
    const part = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-11-06", reason: "Price correction", amount: 58, vatAmount: 8 });
    assert.equal(part.json.ok, true, JSON.stringify(part.json));
    assert.deepEqual([await balance("6014"), await balance("6016")], [91.2, 60.8], "a partial note takes the invoice's proportions");
    const rest = await run("sales.saveCreditNote", { customerId: "c1", invoiceId, creditDate: "2026-11-07", reason: "Returned", amount: 1102, vatAmount: 152 });
    assert.equal(rest.json.ok, true, JSON.stringify(rest.json));
    assert.deepEqual([await balance("6014"), await balance("6016")], [0, 0], "the last note clears every tax account");
    assert.equal(await tbZero(), true);
  });
});

test("Fix 642: debit notes reverse the input tax on the accounts the bill used", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] })).json.ok, true);
    assert.equal((await bill()).json.ok, true);
    assert.equal((await setup({ parts: [] })).json.ok, true);
    const purchaseId = (await booksQuery("select id from purchases"))[0].id;
    const dn = await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId, debitDate: "2026-11-06", reason: "Returned", amount: 1160, vatAmount: 160 });
    assert.equal(dn.json.ok, true, JSON.stringify(dn.json));
    assert.deepEqual([await balance("2010"), await balance("2011")], [0, 0]);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 642: the setup never takes over an account that is not a tax account", async () => {
  await withGeneralBooks(async () => {
    await booksQuery("insert into accounts (id, code, name, type, is_active, report_group) values ('loan-acc', '6016', 'Equipment loan', 'LIABILITY', true, 'liability.noncurrent.loans')");
    const r = await setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] });
    assert.equal(r.json.ok, false);
    assert.match(JSON.stringify(r.json), /6016 \(Equipment loan\) is already used/);
    const row = (await booksQuery("select name, report_group from accounts where code = '6016'"))[0];
    assert.deepEqual([row.name, row.report_group], ["Equipment loan", "liability.noncurrent.loans"], "the account is unchanged");
    // the setup was not saved either: no split
    const saved = JSON.parse((await booksQuery("select general_tax from settings where id = 'company'"))[0].general_tax || "{}");
    assert.equal((saved.parts || []).length, 0);
  });
});

test("Fix 642: reverse charge is refused while input tax is never recoverable", async () => {
  await withGeneralBooks(async () => {
    const r = await setup({ reverseCharge: true, inputRecovery: "no" });
    assert.equal(r.json.ok, false);
    assert.match(JSON.stringify(r.json), /Reverse charge cannot be used while input tax is never recoverable/);
  });
});

test("Fix 642: the tax report counts only posted documents", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    assert.equal((await sale("2026-11-05", { items: [{ description: "Consulting", quantity: 2, unitPrice: 500, amount: 1000, vatAmount: 160 }] })).json.ok, true);
    for (const [id, status] of [["d1", "DRAFT"], ["d2", "VOID"], ["d3", "REVERSED"], ["d4", "CANCELLED"]]) {
      await booksQuery("insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, discount, vat_amount, total_amount, status) values ($1, $2, '2026-11-05', 'c1', 100, 0, 16, 116, $3)", [id, `X-${id}`, status]);
    }
    const rep = await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET");
    assert.equal(rep.json.ok, true, JSON.stringify(rep.json));
    const data = rep.json.value;
    assert.equal(data.totals.outputTax, 160);
    assert.equal(data.sales.length, 1);
  });
});
