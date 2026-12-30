// Fix 758: sales and purchase analysis read from real books. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix758-bundle-"));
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

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix758-"));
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
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading'), ('c2', 'C-2', 'Zulu Stores')");
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    const auth = await import("../src/lib/ensure-auth.ts");
    const { GEN_SEED } = await import("../src/lib/tax/packs/gen/seed.ts");
    await auth.seedCoa(booksSql(), GEN_SEED.chart);
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await (await import("../src/lib/tax-schema.ts")).ensureTaxRates(booksSql());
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

const ok = (r) => { assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json.value; };
const analysis = async (data) => ok(await run("analysis-report.analysisReport", data, "user-admin", "GET"));
const inv = (customerId, date, items, salesPerson = "") =>
  run("sales.saveInvoice", { customerId, invoiceDate: date, paymentMethod: "CREDIT", salesPerson, items: items.map((i) => ({ itemId: i.itemId || "", description: i.description, quantity: i.q, unitPrice: i.p, amount: i.q * i.p, vatAmount: 0 })) });

test("sales analysis by customer, item, month and sales person ties to the documents; Top-N gathers the rest", async () => {
  await withBooks(async () => {
    await booksQuery("insert into items (id, code, name, is_service) values ('i1', 'SRV-1', 'Consulting', true), ('i2', 'SRV-2', 'Training', true)");
    ok(await inv("c1", "2026-10-10", [{ itemId: "i1", description: "Consulting", q: 2, p: 500 }], "Ali"));
    ok(await inv("c2", "2026-10-20", [{ itemId: "i1", description: "Consulting", q: 1, p: 400 }, { itemId: "i2", description: "Training", q: 1, p: 100 }], "Sara"));
    ok(await inv("c1", "2026-11-05", [{ description: "Typed work", q: 1, p: 250 }], "Ali"));
    await booksQuery("insert into credit_notes (id, credit_note_no, credit_date, customer_id, amount, vat_amount) values ('cn1', 'CN-1', '2026-11-10', 'c1', 100, 0)");
    await booksQuery("insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, total_amount, status) values ('x-cancel', 'X-1', '2026-10-12', 'c2', 9999, 9999, 'CANCELLED')");

    const range = { from: "2026-10-01", to: "2026-12-31" };
    const party = await analysis({ side: "sales", by: "party", ...range });
    const alpha = party.rows.find((r) => r.name === "Alpha Trading");
    const zulu = party.rows.find((r) => r.name === "Zulu Stores");
    assert.deepEqual([alpha.docs, alpha.net, alpha.notes, alpha.netAfter], [2, 1250, 100, 1150]);
    assert.deepEqual([zulu.docs, zulu.net, zulu.notes, zulu.netAfter], [1, 500, 0, 500]);
    assert.equal(party.totals.net, 1750, "the cancelled invoice is not counted");
    assert.equal(party.totals.netAfter, 1650);
    assert.equal(party.rows[0].name, "Alpha Trading", "largest first");
    assert.equal(alpha.share, Math.round((1150 / 1650) * 1000) / 10);

    // the same total from every view
    const month = await analysis({ side: "sales", by: "month", ...range });
    assert.deepEqual(month.rows.map((r) => [r.name, r.net]).sort(), [["November 2026", 250], ["October 2026", 1500]].sort());
    assert.equal(month.totals.netAfter, 1650);
    const person = await analysis({ side: "sales", by: "person", ...range });
    assert.equal(person.rows.find((r) => r.name === "Ali").net, 1250);
    assert.equal(person.totals.netAfter, 1650);
    const item = await analysis({ side: "sales", by: "item", ...range });
    const consulting = item.rows.find((r) => r.name === "Consulting");
    assert.deepEqual([consulting.qty, consulting.net, consulting.docs], [3, 1400, 2]);
    assert.ok(item.rows.some((r) => r.key === "typed" && r.net === 250), "typed lines are one row");
    assert.ok(item.rows.some((r) => r.name.startsWith("Credit / debit notes") && r.netAfter === -100));
    assert.equal(item.totals.netAfter, 1650, "items, discount and notes add up to the documents");

    // Top 1 keeps the largest and gathers the rest
    const top = await analysis({ side: "sales", by: "party", ...range, top: 5 });
    assert.equal(top.rows.length, 2, "fewer groups than the limit: nothing is gathered");
    const topOne = (await import("../src/lib/analysis-report.ts")).buildAnalysis({ groups: party.rows.filter((r) => !r.key.startsWith("~")).map((r) => ({ key: r.key, code: r.code, name: r.name, docs: r.docs, qty: 0, net: r.net, tax: r.tax, total: r.total, notes: r.notes })), top: 1 });
    assert.deepEqual(topOne.rows.map((r) => r.name), ["Alpha Trading", "Others (1)"]);
    assert.equal(topOne.totals.netAfter, 1650);
    // a period with nothing
    const none = await analysis({ side: "sales", by: "party", from: "2020-01-01", to: "2020-01-31" });
    assert.equal(none.rows.length, 0);
  });
});

test("purchase analysis by vendor and by month; bad dates and a read-only look", async () => {
  await withBooks(async () => {
    ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-10-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 600, amount: 600, vatAmount: 0 }] }));
    ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-2", purchaseDate: "2026-11-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 650, amount: 650, vatAmount: 0 }] }));
    const before = (await booksQuery("select count(*)::int as n from vouchers"))[0].n;
    const vendor = await analysis({ side: "purchases", by: "party", from: "2026-10-01", to: "2026-12-31" });
    assert.deepEqual(vendor.rows.map((r) => [r.name, r.docs, r.net, r.netAfter]), [["Beta Supplies", 2, 1250, 1250]]);
    const month = await analysis({ side: "purchases", by: "month", from: "2026-10-01", to: "2026-12-31", order: "name" });
    assert.deepEqual(month.rows.map((r) => r.name), ["November 2026", "October 2026"].sort());
    assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, before, "nothing is posted");
    const bad = await run("analysis-report.analysisReport", { side: "sales", by: "party", from: "2026-12-31", to: "2026-01-01" }, "user-admin", "GET");
    assert.equal(bad.json.ok, false);
  });
});
