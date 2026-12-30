// Fix 280: fixed asset opening and depreciation (the journals that were posted outside a transaction) still post whole and balanced
// through the real books server after the journal became all-or-nothing.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix280-bundle-"));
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

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix280-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ invoices: { view: true, add: true }, purchases: { view: true, add: true }, receipts: { view: true }, vendorPayments: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    // the real chart of accounts, tax rates and places of supply of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts");
    await auth.seedCoa(booksSql());
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}



test("a fixed asset with an opening value and a depreciation: both journals are whole and balanced", async () => {
  await withBooks(async () => {
    const parents = await booksQuery("select id, code, name from accounts where account_kind = 'fixed-asset' order by code limit 5");
    const saved = await run("ledger.saveFixedAsset", { code: "", name: "Delivery Van", qty: 1, rate: 50000, asOf: "2026-01-01", parentId: parents[0]?.id || "" });
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    assert.equal(saved.json.value.posted, true, JSON.stringify(saved.json.value));
    const assetId = (await booksQuery("select id from accounts where code = $1", [saved.json.value.code]))[0].id;
    const dep = await run("ledger.depreciateFixedAsset", { id: assetId, date: "2026-06-30", amount: 5000, requestId: "r1" });
    assert.equal(dep.json.ok, true, JSON.stringify(dep.json));
    const again = await run("ledger.depreciateFixedAsset", { id: assetId, date: "2026-06-30", amount: 5000, requestId: "r1" });
    assert.equal(again.json.ok, true, "the same request is answered, not posted twice");
    const vouchers = await booksQuery("select v.id, round(sum(l.debit)::numeric,2) as d, round(sum(l.credit)::numeric,2) as c, count(*)::int as n from vouchers v join voucher_lines l on l.voucher_id = v.id group by v.id");
    assert.equal(vouchers.length, 2, "opening + one depreciation");
    for (const v of vouchers) { assert.equal(String(v.d), String(v.c)); assert.ok(v.n >= 2); }
    const orphans = await booksQuery("select count(*)::int as n from vouchers v where not exists (select 1 from voucher_lines l where l.voucher_id = v.id)");
    assert.equal(orphans[0].n, 0);
    const totals = (await booksQuery("select round(sum(debit)::numeric,2) as d, round(sum(credit)::numeric,2) as c from voucher_lines"))[0];
    assert.equal(String(totals.d), "55000.00");
    assert.equal(String(totals.c), "55000.00");
  });
});
