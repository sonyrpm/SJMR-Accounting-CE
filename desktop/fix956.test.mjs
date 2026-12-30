// Fix 956: levies on some rates, prices that hold the levies, tax-free customers, exact split of returns. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix956-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix956-"));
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

const bal = async (code) => { const r = (await booksQuery("select coalesce(sum(l.debit),0)::float8 d, coalesce(sum(l.credit),0)::float8 c from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0]; return Math.round((Number(r.c) - Number(r.d)) * 100) / 100; };
const good = (r) => { assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json.value; };
const RATE = (name, pct, category = "standard", id = "") => ({ id, name, pct: String(pct), category, code: "", label: "", scope: "both", authority: "", exemptReason: "", validFrom: "", validTo: "", active: true });
const BASE = { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "TIN" };
const EXCISE = { name: "Excise", kind: "fixed", value: 0.75, scope: "both", rates: ["Drinks"] };
const HEALTH = { name: "Health levy", kind: "percent", value: 2.5, scope: "both" };
async function activate(patch = {}, rates = [RATE("Standard", 16), RATE("Drinks", 16), RATE("Exempt", 0, "exempt")]) {
  const old = await booksQuery("select id, name from tax_rates");
  const list = rates.map((r) => ({ ...r, id: old.find((o) => o.name === r.name)?.id || "" }));
  return run("general-tax.saveGeneralTax", { ...BASE, ...patch, rateList: list, removedRates: old.filter((o) => !list.some((r) => r.id === o.id)).map((o) => o.id) });
}
const rateId = async (name) => (await booksQuery("select id from tax_rates where name = $1", [name]))[0].id;
const line = (description, quantity, unitPrice, more = {}) => ({ description, quantity, unitPrice, amount: quantity * unitPrice, vatAmount: 0, ...more });
const invoice = (items, extra = {}) => run("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-12-05", paymentMethod: "CREDIT", items, ...extra });
const last = async (table) => (await booksQuery(`select to_jsonb(d) as d from ${table} d order by created_at desc limit 1`))[0].d;
const linesOf = async (id) => booksQuery("select id, item_id, quantity::float8 q, amount::float8 a, vat_amount::float8 v, unit_price::float8 p from invoice_items where invoice_id = $1 order by sort_order", [id]);

test("Fix 956: a levy goes on the ticked rate only; returning a line gives back exactly that line's tax and levy", async () => {
  await withGeneralBooks(async () => {
    const bad = await activate({ extras: [{ ...EXCISE, rates: ["Beer"] }] });
    assert.match(JSON.stringify(bad.json), /Excise goes on the rate Beer, which is not an active rate/);
    good(await activate({ extras: [HEALTH, EXCISE] }));
    const drinks = await rateId("Drinks");
    good(await invoice([line("Juice", 10, 12, { taxRateId: drinks }), line("Chair", 1, 80)]));
    const inv = await last("invoices");
    // VAT 16% of 200 = 32; Health 2.5% of 200 = 5; Excise 10 x 0.75 = 7.50 on the juice only
    assert.deepEqual([inv.vat_amount, inv.total_amount], [44.5, 244.5]);
    assert.deepEqual(JSON.parse(inv.gen_extra_tax).map((x) => [x.name, x.amount, x.lines]), [["Health levy", 5, [3, 2]], ["Excise", 7.5, [7.5, 0]]]);
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [32, 5, 7.5]);
    const [juice, chair] = await linesOf(inv.id);
    // the chair comes back: 80 + 12.80 + 2.00, no excise
    const back = (l, q) => ({ invoiceItemId: l.id, itemId: l.item_id || "", description: "x", quantity: q, unitPrice: l.p, amount: Math.round(l.a * q / l.q * 100) / 100, vatAmount: Math.round(l.v * q / l.q * 100) / 100 });
    const note = async (l, q) => { const b = back(l, q); return run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: "2026-12-06", reason: "Returned", amount: Math.round((b.amount + b.vatAmount) * 100) / 100, vatAmount: b.vatAmount, items: [b] }); };
    good(await note(chair, 1));
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [19.2, 3, 7.5]);
    const print = good(await run("sales.getPrintDoc", { kind: "credit-note", id: (await last("credit_notes")).id }, "user-admin", "GET"));
    assert.deepEqual(print.doc.genTax.taxLines, [{ label: "VAT 16%", amount: 12.8 }, { label: "Health levy", amount: 2 }]);
    good(await note(juice, 3));
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [13.44, 2.1, 5.25]);
    good(await note(juice, 7));
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6022")], [0, 0, 0]);
    assert.equal(await tbZero(), true);
    const rep = good(await run("general-tax.generalTaxReport", { from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.deepEqual(rep.reconcile.docs, []);
    assert.deepEqual(rep.outputByRate.filter((r) => r.name).map((r) => [r.name, r.taxable, r.tax]), [["Health levy", 200, 5], ["Excise", 120, 7.5]]);
  });
});

test("Fix 956: a levy whose account was changed later is still taken back on the account the invoice used", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ extras: [HEALTH] }));
    good(await invoice([line("Chair", 1, 100)]));
    const inv = await last("invoices");
    good(await activate({ extras: [{ ...HEALTH, output: "6031", input: "2031" }] }));
    good(await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: "2026-12-06", reason: "Returned", amount: 118.5, vatAmount: 18.5 }));
    assert.deepEqual([await bal("6014"), await bal("6021"), await bal("6031")], [0, 0, 0]);
  });
});

test("Fix 956: a price with the tax inside holds the levies too; the customer pays exactly the price; an unchanged document keeps its tax", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ pricesIncl: true, extras: [HEALTH, EXCISE] }));
    const drinks = await rateId("Drinks");
    const items = [line("Juice", 3, 0, { unitPrice: 9.99, unitPriceIncl: 9.99, taxRateId: drinks }), line("Chair", 1, 0, { unitPrice: 100, unitPriceIncl: 100 })];
    good(await invoice(items, { discount: 0, discountIncl: 0 }));
    const inv = await last("invoices");
    assert.equal(inv.total_amount, 129.97);
    const [juice, chair] = await linesOf(inv.id);
    assert.equal(Math.round((juice.a + juice.v) * 100) / 100, 29.97);
    assert.equal(Math.round((chair.a + chair.v) * 100) / 100, 100);
    assert.equal(chair.a, 84.39); // 100 / 1.185
    assert.equal(juice.a, 23.39); // (29.97 - 2.25) / 1.185
    assert.equal(await bal("6022"), 2.25);
    assert.equal(Math.round(((await bal("6014")) + (await bal("6021")) + (await bal("6022"))) * 100) / 100, inv.vat_amount);
    good(await invoice(items, { discount: 10, discountIncl: 10 }));
    const cut = await last("invoices");
    assert.deepEqual([cut.total_amount, cut.discount_incl], [119.97, 10]);
    assert.equal(Math.round((cut.subtotal - cut.discount + cut.vat_amount) * 100) / 100, 119.97);
    assert.equal(await tbZero(), true);
    // the levies change; saving the first invoice again with another note keeps its figures
    good(await activate({ pricesIncl: true, extras: [{ ...HEALTH, value: 5 }] }));
    const edit = { id: inv.id, invoiceNo: inv.invoice_no, customerId: "c1", invoiceDate: "2026-12-05", paymentMethod: "CREDIT", discount: 0, discountIncl: 0, taxRateId: inv.tax_rate_id, vatKind: "STANDARD", items: items.map((x, i) => ({ ...x, id: [juice, chair][i].id })) };
    good(await run("sales.saveInvoice", { ...edit, notes: "thanks", hiSecPin: "5555" }));
    let now = (await booksQuery("select to_jsonb(d) as d from invoices d where id = $1", [inv.id]))[0].d;
    assert.deepEqual([now.total_amount, now.vat_amount, now.notes, now.gen_extra_tax], [129.97, inv.vat_amount, "thanks", inv.gen_extra_tax]);
    // a changed line takes today's levies
    good(await run("sales.saveInvoice", { ...edit, items: [edit.items[0], { ...edit.items[1], quantity: 2 }], hiSecPin: "5555" }));
    now = (await booksQuery("select to_jsonb(d) as d from invoices d where id = $1", [inv.id]))[0].d;
    assert.equal(now.total_amount, 229.97);
    assert.deepEqual(JSON.parse(now.gen_extra_tax).map((x) => x.name), ["Health levy"]);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 956: an order typed with the tax inside goes quotation, proforma, invoice with the same figures", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ pricesIncl: true, extras: [HEALTH] }));
    good(await run("sales.saveProforma", { customerId: "c1", proformaDate: "2026-12-05", items: [line("Chair", 2, 0, { unitPrice: 50, unitPriceIncl: 50 })], discount: 0, discountIncl: 0 }));
    const p = await last("proformas");
    assert.equal(p.total_amount, 100);
    good(await run("sales.convertProforma", { id: p.id }));
    const inv = await last("invoices");
    assert.deepEqual([inv.total_amount, inv.vat_amount, inv.gen_extra_tax], [100, p.vat_amount, p.gen_extra_tax]);
    assert.equal(await bal("6021"), JSON.parse(p.gen_extra_tax)[0].amount);
  });
});

test("Fix 956: a tax-free customer: certificate kept and printed, POS without tax, tax again after the last day", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ extras: [HEALTH] }));
    assert.match(JSON.stringify((await run("masters.saveCustomer", { id: "c1", name: "Alpha Trading", tax_free: true, tax_free_cert: "x", tax_free_until: "soon" })).json), /not a date/);
    good(await run("masters.saveCustomer", { id: "c1", name: "Alpha Trading", tax_free: true, tax_free_cert: "EX-77", tax_free_until: "2026-12-31" }));
    good(await run("masters.saveCustomer", { id: "c1", name: "Alpha Trading Ltd" })); // a save without the fields keeps them
    const exempt = await rateId("Exempt");
    await booksQuery("insert into items (id, name, unit, unit_price, is_service, is_active, default_tax_rate_id) values ('i1', 'Advice', 'NOS', 50, true, true, $1)", [await rateId("Standard")]);
    good(await invoice([line("Advice", 1, 50, { itemId: "i1" })], { taxRateId: exempt, vatKind: "EXEMPT" }));
    const inv = await last("invoices");
    assert.deepEqual([inv.vat_amount, inv.vat_kind, inv.tax_free_note], [0, "EXEMPT", "No VAT: tax-free customer, certificate EX-77, valid until 31/12/2026"]);
    const doc = good(await run("sales.getPrintDoc", { kind: "invoice", id: inv.id }, "user-admin", "GET")).doc;
    assert.equal(doc.items[0].taxReason, inv.tax_free_note);
    // the counter: the screen sends the usual rate, the main PC takes the tax off
    const pos = good(await run("pos.savePosSale", { requestKey: "pos-956-0001", customerId: "c1", invoiceDate: "2026-12-06", paymentMethod: "CREDIT", tendered: 0, taxRateId: await rateId("Standard"), items: [line("Advice", 2, 50, { itemId: "i1", taxRateId: await rateId("Standard") })] }));
    assert.equal(pos.total, 100);
    const late = good(await run("pos.savePosSale", { requestKey: "pos-956-0002", customerId: "c1", invoiceDate: "2027-01-05", paymentMethod: "CREDIT", tendered: 0, taxRateId: await rateId("Standard"), items: [line("Advice", 2, 50, { itemId: "i1", taxRateId: await rateId("Standard") })] }));
    assert.equal(late.total, 118.5);
    assert.equal((await last("invoices")).tax_free_note, null);
    // a person may still charge the tax
    good(await invoice([line("Advice", 1, 50, { itemId: "i1" })]));
    assert.equal((await last("invoices")).vat_amount, 9.25);
  });
});

test("Fix 956: a bill with levies: a typed amount on a debit note is accepted and shared; a part claimed back", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ extras: [HEALTH, EXCISE] }));
    const bill = (extra) => run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: `B-${Math.random().toString(36).slice(2, 7)}`, purchaseDate: "2026-12-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [line("Juice", 10, 10, { taxRateId: "" })], ...extra });
    good(await bill({ taxRateId: await rateId("Drinks") }));
    const b = await last("purchases");
    assert.equal(b.total_amount, 126); // 100 + 16 + 2.50 + 7.50
    // price correction of half: 63 with tax 13 inside
    good(await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: b.id, debitDate: "2026-12-04", amount: 63, vatAmount: 13, reason: "Price" }));
    assert.deepEqual([await bal("2010"), await bal("2021"), await bal("2022")], [-8, -1.25, -3.75]);
    good(await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: b.id, debitDate: "2026-12-04", amount: 63, vatAmount: 13, reason: "Rest" }));
    assert.deepEqual([await bal("2010"), await bal("2021"), await bal("2022")], [0, 0, 0]);
    assert.equal(await tbZero(), true);
  });
});
