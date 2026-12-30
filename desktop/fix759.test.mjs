// Fix 759: day book, cash and bank book, registers and the bank check read from real books. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix759-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix759-"));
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
const books = async (data) => ok(await run("books-report.booksReport", data, "user-admin", "GET"));
const one = async (sqlText) => String((await booksQuery(sqlText))[0].code);

test("day book, cash and bank book, registers and the bank check agree with the posted books", async () => {
  await withBooks(async () => {
    const cash = await one("select code from accounts where report_group = 'asset.current.cash' order by code limit 1");
    const eq = await one("select code from accounts where type = 'EQUITY' order by code limit 1");
    const exp = await one("select code from accounts where type = 'EXPENSE' order by code limit 1");
    const journal = async (date, narration, lines) => ok(await run("ledger.saveJournal", { date, narration, lines }));
    await journal("2026-01-05", "Capital", [{ code: cash, debit: 10000, credit: 0 }, { code: eq, debit: 0, credit: 10000 }]);
    await journal("2026-02-10", "Rent paid", [{ code: exp, debit: 300, credit: 0 }, { code: cash, debit: 0, credit: 300 }]);
    await journal("2026-02-20", "More capital", [{ code: cash, debit: 500, credit: 0 }, { code: eq, debit: 0, credit: 500 }]);
    await journal("2026-02-25", "Entered wrongly", [{ code: exp, debit: 77, credit: 0 }, { code: cash, debit: 0, credit: 77 }]);
    await booksQuery("update vouchers set reversed_by = 'rev-1' where narration = 'Entered wrongly'");

    // day book
    const day = await books({ kind: "daybook", from: "2026-02-01", to: "2026-02-28", detail: true });
    assert.deepEqual(day.day.vouchers.map((v) => v.narration), ["Rent paid", "More capital"], "a reversed voucher is not listed");
    assert.equal(day.day.debit, day.day.credit, "every voucher balances, so the day book does");
    assert.ok(day.day.lines.length >= 4);
    assert.match(day.day.vouchers[0].accounts, /^Dr .+ · Cr .+$/, "Fix 762: each voucher names its main accounts");
    const onlyRent = await books({ kind: "daybook", from: "2026-01-01", to: "2026-12-31", sourceType: day.day.vouchers[0].type || "(none)" });
    assert.ok(onlyRent.day.vouchers.length >= 1);

    // cash and bank book: opening, lines, closing = the ledger
    const cb = await books({ kind: "cashbook", from: "2026-02-01", to: "2026-02-28", account: cash });
    assert.equal(cb.cash.opening, 10000);
    assert.equal(cb.cash.closing, 10200);
    assert.equal(cb.cash.debit, 500);
    assert.equal(cb.cash.credit, 300);
    const ledger = ok(await run("ledger.accountLedger", { code: cash, from: "2026-02-01", to: "2026-02-28" }, "user-admin", "GET"));
    assert.equal(ledger.closing, cb.cash.closing);
    assert.equal(cb.cash.lines.at(-1).balance, cb.cash.closing);
    const all = await books({ kind: "cashbook", from: "2026-02-01", to: "2026-02-28", account: "all" });
    assert.equal(all.cash.closing, 10200);
    assert.ok(all.cash.accounts.some((a) => a.code === cash));
    await assert.rejects(async () => { const r = await run("books-report.booksReport", { kind: "cashbook", from: "2026-02-01", to: "2026-02-28", account: eq }, "user-admin", "GET"); if (r.json.ok === false) throw new Error(r.json.error || "refused"); });

    // bank check
    const bank = await books({ kind: "bankrec", from: "2026-01-01", to: "2026-02-28", account: cash });
    assert.equal(bank.bank.book, 10200);
    assert.ok(bank.bank.recent.every((l) => l.date >= "2026-01-14"), "only the last 45 days");
    const { bankReconciliation } = await import("../src/lib/books-report.ts");
    assert.deepEqual(bankReconciliation(bank.bank.book, 10250), { book: 10200, statement: 10250, difference: 50, side: "bank-higher" });

    // nothing posted by reading
    const vouchers = (await booksQuery("select count(*)::int as n from vouchers"))[0].n;
    await books({ kind: "daybook", from: "2026-01-01", to: "2026-12-31" });
    assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, vouchers);
    const badDates = await run("books-report.booksReport", { kind: "daybook", from: "2026-12-31", to: "2026-01-01" }, "user-admin", "GET");
    assert.equal(badDates.json.ok, false);
  });
});

test("receipts and payments registers list the documents with totals by method", async () => {
  await withBooks(async () => {
    await booksQuery("insert into invoices (id, invoice_no, invoice_date, customer_id, subtotal, total_amount, status) values ('inv1', 'I-1', '2026-03-01', 'c1', 1000, 1000, 'UNPAID')");
    await booksQuery("insert into receipts (id, receipt_no, receipt_date, customer_id, amount, discount_amount, payment_method) values ('r1', 'RV-1', '2026-03-02', 'c1', 600, 0, 'CASH'), ('r2', 'RV-2', '2026-03-03', 'c2', 250, 10, 'CHEQUE'), ('r3', 'RV-3', '2026-04-03', 'c1', 999, 0, 'CASH')");
    await booksQuery("insert into vendor_payments (id, payment_no, payment_date, supplier_id, amount, payment_method) values ('p1', 'PV-1', '2026-03-05', 's1', 400, 'BANK_TRANSFER')");
    const r = await books({ kind: "receipts", from: "2026-03-01", to: "2026-03-31" });
    assert.deepEqual(r.register.rows.map((x) => [x.no, x.party, x.amount]), [["RV-1", "Alpha Trading", 600], ["RV-2", "Zulu Stores", 250]]);
    assert.equal(r.register.amount, 850);
    assert.equal(r.register.discount, 10);
    assert.deepEqual(r.register.byMethod.map((m) => [m.count, m.amount]), [[1, 600], [1, 250]]);
    assert.equal(r.register.byMethod[0].method, "CASH");
    const p = await books({ kind: "payments", from: "2026-03-01", to: "2026-03-31" });
    assert.deepEqual(p.register.rows.map((x) => [x.no, x.party, x.amount, x.method]), [["PV-1", "Beta Supplies", 400, "BANK_TRANSFER"]]);
  });
});
