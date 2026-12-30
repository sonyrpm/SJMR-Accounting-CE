// Fix 650-652: default tax codes, print profile and issue snapshot, report by authority and ledger check. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix650-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix650-"));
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



const rateRow = async (id, rate, extra = {}) => {
  const f = { code: id.toUpperCase(), category: rate > 0 ? "standard" : "zero", scope: "both", authority: "", ...extra };
  await booksQuery("insert into tax_rates (id, name, rate, is_default, is_active, code, category, scope, authority) values ($1,$2,$3,false,true,$4,$5,$6,$7)", [id, `${f.code} ${rate}%`, rate, f.code, f.category, f.scope, f.authority || null]);
};
const goods = { description: "Goods", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 0 };

test("Fix 650: customer default wins over the item default, a hand-chosen code keeps its reason, edits are not changed", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    await rateRow("red8", 8);
    await rateRow("low4", 4);
    await rateRow("buy2", 2, { scope: "purchases" });
    await booksQuery("insert into items (id, code, name, unit, is_service) values ('i1', 'IT-1', 'Widget', 'NOS', false)");
    assert.equal((await run("tax-rates.setTaxDefault", { kind: "item", id: "i1", taxRateId: "red8" })).json.ok, true);
    // a purchases-only code cannot be a customer's default
    const refused = await run("tax-rates.setTaxDefault", { kind: "customer", id: "c1", taxRateId: "buy2" });
    assert.match(JSON.stringify(refused.json), /purchases only/);
    const hit = (await run("tax-rates.lineTaxDefault", { side: "sales", partyId: "c1", itemId: "i1" }, "user-admin", "GET")).json.value;
    assert.deepEqual(hit, { taxRateId: "red8", source: "item" });
    // item default: 8%
    const a = await sale("2026-11-05", { items: [{ ...goods, itemId: "i1" }] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const lineA = (await booksQuery("select l.tax_rate_id, l.vat_amount::float8 v from invoice_items l join invoices i on i.id = l.invoice_id where i.invoice_date = '2026-11-05'"))[0];
    assert.deepEqual([lineA.tax_rate_id, lineA.v], ["red8", 8]);
    // the customer's default comes first
    await run("tax-rates.setTaxDefault", { kind: "customer", id: "c1", taxRateId: "low4" });
    const b = await sale("2026-11-06", { items: [{ ...goods, itemId: "i1" }] });
    assert.equal(b.json.ok, true, JSON.stringify(b.json));
    const inv = (await booksQuery("select id, vat_amount::float8 v from invoices where invoice_date = '2026-11-06'"))[0];
    assert.equal(inv.v, 4);
    // a code chosen by hand stays, with its reason
    const c = await sale("2026-11-07", { items: [{ ...goods, itemId: "i1", taxRateId: "red8", taxPercent: 8, taxNote: "Export paperwork pending" }] });
    assert.equal(c.json.ok, true, JSON.stringify(c.json));
    const lineC = (await booksQuery("select l.tax_rate_id, l.tax_note from invoice_items l join invoices i on i.id = l.invoice_id where i.invoice_date = '2026-11-07'"))[0];
    assert.deepEqual([lineC.tax_rate_id, lineC.tax_note], ["red8", "Export paperwork pending"]);
    // an edit of an older invoice is not moved to a new default
    await run("tax-rates.setTaxDefault", { kind: "customer", id: "c1", taxRateId: "" });
    await run("tax-rates.setTaxDefault", { kind: "item", id: "i1", taxRateId: "" });
    const docRate = (await booksQuery("select id from tax_rates where is_default and is_active"))[0];
    const plain = await sale("2026-11-08", { taxRateId: docRate.id, items: [goods] });
    const plainId = (await booksQuery("select id from invoices where invoice_date = '2026-11-08'"))[0].id;
    assert.equal(plain.json.ok, true);
    await run("tax-rates.setTaxDefault", { kind: "customer", id: "c1", taxRateId: "low4" });
    const edit = await sale("2026-11-08", { id: plainId, taxRateId: docRate.id, items: [goods] });
    assert.equal(edit.json.ok, true, JSON.stringify(edit.json));
    assert.equal((await booksQuery("select vat_amount::float8 v from invoices where id = $1", [plainId]))[0].v, 16);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 650: a code used outside its dates names the version valid on that date", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    await booksQuery("insert into tax_rates (id, name, rate, is_active, code, category, scope, valid_to) values ('v1','STD 16% (old)',16,true,'STD','standard','both','2026-06-30')");
    await booksQuery("insert into tax_rates (id, name, rate, is_active, code, category, scope, valid_from) values ('v2','STD 18%',18,true,'STD','standard','both','2026-07-01')");
    const r = await sale("2026-11-05", { taxRateId: "v1", items: [{ ...goods, taxRateId: "v1", taxPercent: 16 }] });
    assert.match(JSON.stringify(r.json), /Use STD 18% \(the version of STD valid on that date\)/);
  });
});

test("Fix 651: print profile saved, issue snapshot kept for reprints, a tax row per part", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({ parts: [{ name: "National", sharePct: 75 }, { name: "County", sharePct: 25 }] })).json.ok, true);
    const bad = await run("general-tax.saveGeneralPrint", { dateFormat: "dmy", regNo: "C-1" });
    assert.match(JSON.stringify(bad.json), /Give the registration number a name/);
    const ok = await run("general-tax.saveGeneralPrint", { dateFormat: "dmon", regLabel: "Company reg. no", regNo: "C-12345", legalNote: "Goods remain ours until paid.", isoOnTotal: true });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    const docRate = (await booksQuery("select id from tax_rates where is_default and is_active"))[0];
    assert.equal((await sale("2026-11-05", { taxRateId: docRate.id, items: [{ ...goods, amount: 100 }] })).json.ok, true);
    const id = (await booksQuery("select id from invoices"))[0].id;
    // the setup's tax name changes later: the invoice keeps what it was issued with
    assert.equal((await setup({ taxName: "GST", parts: [{ name: "National", sharePct: 75 }, { name: "County", sharePct: 25 }] })).json.ok, true);
    const p = (await run("sales.getPrintDoc", { kind: "invoice", id }, "user-admin", "GET")).json.value;
    assert.equal(JSON.parse(p.doc.issueSnapshot).taxName, "VAT");
    assert.deepEqual(p.doc.genTax.taxLines.map((t) => [t.label, t.amount]), [["VAT 16% (National)", 12], ["VAT 16% (County)", 4]]);
    assert.match(p.settings.general_print, /C-12345/);
    const { generalPrintSettings, generalPrintDoc, generalTotalLabel, printDocDate, printTaxName } = await import("../src/lib/general-print.ts");
    const s = generalPrintSettings(p.settings, p.doc);
    assert.equal(printTaxName(s), "VAT");
    assert.equal(generalTotalLabel(s), "Total KES");
    assert.equal(printDocDate(generalPrintDoc(s, p.doc), "2026-11-05"), "05 Nov 2026");
    const px = JSON.parse(s.invoice_print_opts).pageExtras;
    assert.deepEqual([px.footer, px.footerText, px.pageNo], [true, "Company reg. no: C-12345 · Goods remain ours until paid.", false]);
    // a new invoice now takes the new name
    assert.equal((await sale("2026-11-06", { taxRateId: docRate.id, items: [goods] })).json.ok, true);
    const id2 = (await booksQuery("select id from invoices where invoice_date = '2026-11-06'"))[0].id;
    assert.equal(JSON.parse((await booksQuery("select issue_snapshot from invoices where id = $1", [id2]))[0].issue_snapshot).taxName, "GST");
  });
});

test("Fix 652: report by authority and the check against the ledger names a document that differs", async () => {
  await withGeneralBooks(async () => {
    assert.equal((await setup({})).json.ok, true);
    await rateRow("nat16", 16, { authority: "National Revenue" });
    assert.equal((await sale("2026-11-05", { taxRateId: "nat16", items: [{ ...goods, taxRateId: "nat16", taxPercent: 16 }] })).json.ok, true);
    assert.equal((await bill({ items: [{ description: "Rent", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 16 }] })).json.ok, true);
    const get = async () => (await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET")).json.value;
    let rep = await get();
    assert.deepEqual(rep.byAuthority.map((a) => [a.authority, a.output, a.input]), [["National Revenue", 16, 0], ["No authority set", 0, 16]]);
    assert.deepEqual([rep.reconcile.ledgerOutput, rep.reconcile.reportOutput, rep.reconcile.otherOutput, rep.reconcile.docs.length], [16, 16, 0, 0]);
    // a manual journal on the output tax account shows as another entry, not as a document
    const acc = (await booksQuery("select id from accounts where code = '6014'"))[0].id;
    const cash = (await booksQuery("select id from accounts where code = '1000'"))[0]?.id || (await booksQuery("select id from accounts where type = 'ASSET' limit 1"))[0].id;
    await booksQuery("insert into vouchers (id, entry_no, voucher_date, voucher_type, narration, source_type) values ('mj1',9999,'2026-11-10','JOURNAL','Adjust','Manual')");
    await booksQuery("insert into voucher_lines (id, voucher_id, account_id, account_code, account_name, debit, credit) select 'mj1a','mj1',id,code,name,0,5 from accounts where id = $1 union all select 'mj1b','mj1',id,code,name,5,0 from accounts where id = $2", [acc, cash]);
    // a document whose journal moved another amount is named
    const inv = (await booksQuery("select id, invoice_no from invoices"))[0];
    await booksQuery("update voucher_lines set credit = 15 where account_id = $1 and voucher_id in (select id from vouchers where source_id = $2)", [acc, inv.id]);
    rep = await get();
    assert.equal(rep.reconcile.otherOutput, 4);
    assert.deepEqual(rep.reconcile.docs.map((d) => [d.no, d.side, d.expected, d.posted]), [[inv.invoice_no, "output", 16, 15]]);
  });
});
