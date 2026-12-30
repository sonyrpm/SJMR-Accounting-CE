// Fix 954: the tax setup screen saves the whole rate list with the setup. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix954-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix954-"));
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


const state = async () => (await run("general-tax.getGeneralTax", {}, "user-admin", "GET")).json.value;
/** The rate list as the screen sends it. */
const listOf = (rows) => rows.map((r) => ({ id: r.id, name: r.name, pct: String(r.rate), category: r.category, code: r.code === r.name ? "" : r.code, label: r.label, scope: r.scope, authority: r.authority, exemptReason: r.exemptReason, validFrom: r.validFrom, validTo: r.validTo, active: r.isActive }));
const fresh = (name, pct, extra = {}) => ({ id: "", name, pct: String(pct), category: Number(pct) > 0 ? "standard" : "exempt", code: "", label: "", scope: "both", authority: "", exemptReason: "", validFrom: "", validTo: "", active: true, ...extra });
const activate = (rateList, more = {}, user = "user-admin") => run("general-tax.saveGeneralTax", { ...ON, defaultRatePct: Number(rateList[0]?.pct), rateList, removedRates: [], ...more }, user);

test("one rate list: added, changed, swapped names, usual rate, removed (deleted or only switched off when used)", async () => {
  await withGeneralBooks(async () => {
    const first = await activate([fresh("Standard", 16), fresh("Reduced", 8, { category: "reduced" }), fresh("Exempt", 0, { exemptReason: "Medical" }), fresh("Unused", 3)]);
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    let rates = first.json.value.rates;
    assert.deepEqual(rates.map((r) => [r.name, r.rate, r.category, r.isDefault, r.exemptReason]), [["Standard", 16, "standard", true, ""], ["Reduced", 8, "reduced", false, ""], ["Unused", 3, "standard", false, ""], ["Exempt", 0, "exempt", false, "Medical"]]);
    assert.equal(first.json.value.value.defaultRatePct, 16);
    const by = (name) => rates.find((r) => r.name === name);
    // the reduced rate is used on one line only (not on the head of the invoice)
    const inv = await sale("2026-11-05", { taxRateId: by("Standard").id, items: [
      { description: "A", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 16, taxRateId: by("Standard").id, taxPercent: 16 },
      { description: "B", quantity: 1, unitPrice: 50, amount: 50, vatAmount: 4, taxRateId: by("Reduced").id, taxPercent: 8 }] });
    assert.equal(inv.json.ok, true, JSON.stringify(inv.json));
    const refused = await run("tax-rates.deleteTaxRate", { id: by("Reduced").id });
    assert.match(JSON.stringify(refused.json), /used on 1 documents/, "a rate used only on a line cannot be deleted");

    // names swapped, a new usual rate, two rates taken out
    const ids = { std: by("Standard").id, red: by("Reduced").id, un: by("Unused").id, ex: by("Exempt").id };
    const list = listOf(rates);
    const std = { ...list.find((r) => r.id === ids.std), name: "Exempt" };
    const ex = { ...list.find((r) => r.id === ids.ex), name: "Standard" };
    const second = await activate([fresh("New usual", 18), std, ex], { removedRates: [ids.red, ids.un] });
    assert.equal(second.json.ok, true, JSON.stringify(second.json));
    rates = second.json.value.rates;
    assert.deepEqual(rates.map((r) => [r.name, r.rate, r.isDefault, r.isActive]), [["New usual", 18, true, true], ["Exempt", 16, false, true], ["Reduced", 8, false, false], ["Standard", 0, false, true]]);
    assert.equal(rates.some((r) => r.id === ids.un), false, "a rate no document uses is deleted");
    assert.equal((await booksQuery("select vat_rate::float8 v from settings"))[0].v, 18);
    const doc = (await booksQuery("select vat_amount::float8 v, total_amount::float8 t from invoices"))[0];
    assert.deepEqual([doc.v, doc.t], [20, 170], "the saved invoice keeps its tax");

    // the removed name typed again in one step is the same rate, changed
    const third = await activate([...listOf(rates).filter((r) => r.id !== ids.red), fresh("Reduced", 9)], { removedRates: [ids.red] });
    assert.equal(third.json.ok, true, JSON.stringify(third.json));
    const again = third.json.value.rates.find((r) => r.name === "Reduced");
    assert.deepEqual([again.id, again.rate, again.isActive], [ids.red, 9, true]);

    // no tax: the rates stay for later, none is the default
    const off = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, rateList: [], removedRates: rates.map((r) => r.id) });
    assert.equal(off.json.ok, true, JSON.stringify(off.json));
    assert.deepEqual([off.json.value.value.taxOn, off.json.value.rates.length, off.json.value.rates.some((r) => r.isDefault)], [false, 4, false]);
    assert.equal(await tbZero(), true);
  });
});

test("a wrong list saves nothing; the rates alone may be changed with the tax-settings right, the setup only by an administrator", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await activate([fresh("Standard", 16)])).json.ok, true);
    const before = JSON.stringify(await state());
    for (const [list, words] of [
      [[fresh("A", 5), fresh("a", 6)], /in the list twice/], [[fresh("Free", 0)], /must be above 0%/], [[fresh("A", 5, { id: "nobody" })], /not one of this company/], [[], /Add a rate/],
    ]) assert.match(JSON.stringify((await activate(list, { defaultRatePct: 5 })).json), words);
    assert.equal(JSON.stringify(await state()), before);

    const perms = JSON.stringify({ taxSettings: { view: true, add: true, edit: true, delete: true } });
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-acc','user-acc','acc','Accountant','ACCOUNTANT',$1,true,'plain$x')", [perms]);
    const now = await state();
    const rates = await activate([...listOf(now.rates), fresh("Books", 2)], {}, "user-acc");
    assert.equal(rates.json.ok, true, JSON.stringify(rates.json));
    const setupChange = await activate(listOf((await state()).rates), { reverseCharge: true }, "user-acc");
    assert.match(JSON.stringify(setupChange.json), /Only an administrator can change the tax setup/);
    assert.equal((await state()).value.reverseCharge, false);
  });
});

/** Every document of one day with a 16% line, an 8% line and a line without tax, as the print sheet gets it. */
async function printed(day, setupMore) {
  const { toSheet } = await import("../src/lib/print-doc.ts");
  const old = await state();
  const list = old.value.taxOn ? listOf(old.rates) : [fresh("Standard", 16), fresh("Reduced", 8, { category: "reduced" }), fresh("Exempt", 0, { exemptReason: "Medical" })];
  const on = await activate(list, setupMore);
  assert.equal(on.json.ok, true, JSON.stringify(on.json));
  const by = (n) => on.json.value.rates.find((r) => r.name === n).id;
  await booksQuery("insert into items (id, code, name, unit, is_service) values ('red', 'S-1', 'Line Reduced', 'NOS', true) on conflict (id) do nothing");
  const items = [["Standard", 16], ["Reduced", 8], ["Exempt", 0]].map(([n, p]) => ({ ...(n === "Reduced" ? { itemId: "red" } : {}), description: `Line ${n}`, quantity: 1, unitPrice: 100, amount: 100, vatAmount: p, taxRateId: by(n), taxPercent: p }));
  const head = { taxRateId: by("Standard"), items };
  const ok = (r) => { assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json.value; };
  const supplier = { supplierId: "s1", paymentMethod: "CREDIT", chargeType: "EXPENSE", ...head };
  ok(await sale(day, head));
  ok(await run("sales.saveProforma", { customerId: "c1", proformaDate: day, ...head }));
  ok(await run("quotes.saveQuotation", { customerId: "c1", quotationDate: day, ...head }));
  ok(await run("purchases.savePurchase", { ...supplier, supplierInvNo: `B-${day}`, purchaseDate: day }));
  ok(await run("purchases.savePurchaseOrder", { ...supplier, poDate: day }));
  const inv = (await booksQuery("select id from invoices where invoice_date = $1", [day]))[0];
  const bill = (await booksQuery("select id from purchases where purchase_date = $1", [day]))[0];
  const line = (await booksQuery("select id, vat_amount::float8 v from invoice_items where invoice_id = $1 order by sort_order", [inv.id]))[1];
  ok(await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: day, reason: "Returned", amount: 100 + line.v, vatAmount: line.v, items: [{ itemId: "red", invoiceItemId: line.id, description: "Line Reduced", quantity: 1, unitPrice: 100, amount: 100, vatAmount: line.v }] }));
  ok(await run("purchases.saveDebitNote", { supplierId: "s1", purchaseId: bill.id, debitDate: day, reason: "Damaged", amount: 100 + line.v, vatAmount: line.v, items: [{ ...items[1], vatAmount: line.v }] }));
  const out = {};
  for (const [kind, table, date] of [["invoice", "invoices", "invoice_date"], ["proforma", "proformas", "proforma_date"], ["quotation", "quotations", "quotation_date"], ["purchase", "purchases", "purchase_date"], ["purchase-order", "purchase_orders", "po_date"], ["credit-note", "credit_notes", "credit_date"], ["debit-note", "debit_notes", "debit_date"]]) {
    const id = (await booksQuery(`select id from ${table} where ${date} = $1`, [day]))[0].id;
    const p = (await run("sales.getPrintDoc", { kind, id }, "user-admin", "GET")).json.value;
    const s = toSheet(kind, p.doc);
    const rows = s.taxLines?.map((t) => [t.label, t.amount]) ?? [[`one row ${s.vatRatePct}%`, s.vatAmount]];
    assert.equal(Math.round(rows.reduce((a, r) => a + r[1], 0) * 100), Math.round(s.vatAmount * 100), `${kind}: the tax rows add up to the tax`);
    out[kind] = { rows, head: s.taxHead, lines: s.items.map((x) => x.vatRate), extra: s.items.at(-1).extraDesc };
  }
  return out;
}

test("printed documents: every line shows its own rate, one tax row per rate, levy and part; the rows add up", async () => {
  await withGeneralBooks(async () => {
    const plain = await printed("2026-11-05", {});
    for (const kind of ["invoice", "proforma", "quotation", "purchase", "purchase-order"]) {
      assert.deepEqual(plain[kind].rows, [["VAT 16%", 16], ["VAT 8%", 8]], kind);
      assert.deepEqual(plain[kind].lines, [16, 8, kind === "purchase-order" ? 0 : null], kind);
      assert.equal(plain[kind].head, "VAT", kind);
      if (kind !== "purchase-order") assert.equal(plain[kind].extra, "Exempt: Medical", kind);
    }
    assert.deepEqual([plain["credit-note"].rows, plain["credit-note"].lines], [[["one row 8%", 8]], [8]]);
    assert.deepEqual([plain["debit-note"].rows, plain["debit-note"].lines], [[["one row 8%", 8]], [8]]);

    const levy = await printed("2026-11-06", { extras: [{ name: "Levy", kind: "percent", value: 5 }] });
    assert.deepEqual([levy.invoice.rows, levy.invoice.head], [[["VAT 16%", 16], ["VAT 8%", 8], ["Levy", 10]], "Tax"]);
    for (const kind of ["proforma", "quotation", "purchase", "purchase-order"]) assert.deepEqual(levy[kind].rows, [["VAT 16%", 16], ["VAT 8%", 8], ["Levy", 10]], kind);
    assert.deepEqual(levy["credit-note"].rows, [["VAT 8%", 8], ["Levy", 5]]);
    assert.deepEqual(levy["debit-note"].rows, [["VAT 8%", 8], ["Levy", 5]]);

    const parts = await printed("2026-11-07", { parts: [{ name: "State", sharePct: 50 }, { name: "Federal", sharePct: 50 }] });
    assert.deepEqual(parts.invoice.rows, [["VAT 16% (State)", 8], ["VAT 16% (Federal)", 8], ["VAT 8% (State)", 4], ["VAT 8% (Federal)", 4]]);
    assert.equal(await tbZero(), true);
  });
});
