// Fix 757: comparative statements and the cash flow statement read from real books. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix757-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix757-"));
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
const one = async (sqlText) => String((await booksQuery(sqlText))[0].code);

test("the cash flow statement explains the whole change in cash and bank from real books", async () => {
  await withBooks(async () => {
    const cash = await one("select code from accounts where report_group = 'asset.current.cash' order by code limit 1");
    const ar = await one("select code from accounts where lower(name) like 'accounts receivable%' order by code limit 1");
    const rev = await one("select code from accounts where type = 'REVENUE' order by code limit 1");
    const exp = await one("select code from accounts where type = 'EXPENSE' order by code limit 1");
    const eq = await one("select code from accounts where type = 'EQUITY' order by code limit 1");
    const journal = async (date, lines) => ok(await run("ledger.saveJournal", { date, narration: "t", lines }));
    await journal("2026-01-05", [{ code: cash, debit: 10000, credit: 0 }, { code: eq, debit: 0, credit: 10000 }]);
    await journal("2026-02-10", [{ code: ar, debit: 1000, credit: 0, partyType: "customer", partyId: "c1" }, { code: rev, debit: 0, credit: 1000 }]);
    await journal("2026-02-15", [{ code: cash, debit: 400, credit: 0 }, { code: ar, debit: 0, credit: 400, partyType: "customer", partyId: "c1" }]);
    await journal("2026-02-20", [{ code: exp, debit: 300, credit: 0 }, { code: cash, debit: 0, credit: 300 }]);
    await journal("2026-03-01", [{ code: cash, debit: 5000, credit: 0 }, { code: eq, debit: 0, credit: 5000 }]);
    ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-03-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 600, amount: 600, vatAmount: 0 }] }));

    const fin = async (from, to) => ok(await run("ledger.financialReport", { from, to }, "user-admin", "GET"));
    const { buildCashFlow, compareStatements, dayBefore, previousRange } = await import("../src/lib/comparative-report.ts");
    const { buildProfitAndLoss, buildBalanceSheet } = await import("../src/lib/financial-statement.ts");
    const closing = await fin("2026-02-01", "2026-03-31");
    const d = dayBefore("2026-02-01");
    const opening = await fin(d, d);
    const flow = buildCashFlow(opening, closing, closing);
    assert.equal(flow.opening, 10000);
    assert.equal(flow.closing, 15100);
    assert.equal(flow.operating, 100, "profit 1000 - 300 - 600, receivable +600 and payable +600 cancel");
    assert.equal(flow.investing, 0);
    assert.equal(flow.financing, 5000, "capital introduced");
    assert.equal(flow.netChange, 5100);
    assert.equal(flow.difference, 0, "nothing left unexplained");
    assert.ok(!flow.rows.some((r) => r.key === "diff"));
    const labels = flow.rows.map((r) => r.label).join("|");
    assert.match(labels, /Increase in accounts receivable|Decrease in accounts receivable/);
    assert.match(labels, /Increase in accounts payable/);

    // comparative P&L and balance sheet: the same rows, a column for each period
    const prevRange = previousRange("2026-02-01", "2026-03-31", "previous");
    assert.deepEqual(prevRange, { from: "2025-12-04", to: "2026-01-31" });
    const prev = await fin(prevRange.from, prevRange.to);
    const pl = compareStatements(buildProfitAndLoss(closing, { mode: "summary" }), buildProfitAndLoss(prev, { mode: "summary" }));
    const net = pl.find((r) => r.key === "net");
    assert.deepEqual([net.current, net.previous, net.change], [100, 0, 100]);
    const bs = compareStatements(buildBalanceSheet(closing, { mode: "summary" }), buildBalanceSheet(prev, { mode: "summary" }));
    const assets = bs.find((r) => r.key === "asset-total");
    assert.equal(assets.previous, 10000);
    assert.equal(assets.current, 15700, "cash 15100 + receivable 600");
    assert.equal(Math.round((assets.current - assets.previous) * 100), Math.round(assets.change * 100));
    assert.equal(closing.balance.assetTotal, assets.current);
  });
});
