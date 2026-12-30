// Fix 654: General reverse-charge returns, net by authority with notes, the report read from posting history. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix654-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix752-"));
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
const invoice = (customerId, date, amount) =>
  run("sales.saveInvoice", { customerId, invoiceDate: date, paymentMethod: "CREDIT", items: [{ description: "Consulting", quantity: 1, unitPrice: amount, amount, vatAmount: 0 }] });

const asReceivable = async () => String((await booksQuery("select code from accounts where lower(name) like 'accounts receivable%' order by code limit 1"))[0].code);
const ledger = async (data) => ok(await run("ledger.accountLedger", data, "user-admin", "GET"));

test("the Ledger Report shows the customers behind Accounts Receivable and they add up to the account", async () => {
  await withBooks(async () => {
    const ar = await asReceivable();
    ok(await invoice("c1", "2026-10-10", 1000));
    ok(await invoice("c2", "2026-10-20", 400));
    ok(await invoice("c1", "2026-11-05", 250));
    // one more tagged to c2 by a journal, and a legacy line with no customer tag written straight into the books
    const rev = String((await booksQuery("select code from accounts where type='REVENUE' order by code limit 1"))[0].code);
    ok(await run("ledger.saveJournal", { date: "2026-11-08", narration: "t", lines: [
      { code: ar, debit: 75, credit: 0, narration: "adjust", partyType: "customer", partyId: "c2" },
      { code: rev, debit: 0, credit: 75 },
    ] }));
    await booksQuery("insert into vouchers (id, voucher_date, narration, source_type, entry_no) values ('v-legacy', '2026-11-07', 'legacy', 'Manual', 900001)");
    await booksQuery("insert into voucher_lines (id, voucher_id, account_code, account_name, debit, credit) values ('vl-legacy-1', 'v-legacy', $1, 'AR', 75, 0), ('vl-legacy-2', 'v-legacy', $2, 'Rev', 0, 75)", [ar, rev]);

    const base = { code: ar, from: "2026-11-01", to: "2026-11-30" };
    const plain = await ledger(base);
    const whole = await ledger({ ...base, subAccounts: true });
    const paged = await ledger({ ...base, subAccounts: true, page: 1, pageSize: 2 });
    assert.equal(plain.subAccounts, undefined, "off: nothing extra is read");
    for (const answer of [whole, paged]) {
      const sub = answer.subAccounts;
      assert.ok(sub, "sub-accounts are returned");
      const all = [...sub.rows, ...(sub.unassigned ? [sub.unassigned] : [])];
      const sum = (key) => Math.round(all.reduce((n, r) => n + r[key], 0) * 100) / 100;
      assert.equal(sum("opening"), plain.opening);
      assert.equal(sum("closing"), plain.closing);
      const debit = plain.lines.reduce((n, l) => n + l.debit, 0);
      const credit = plain.lines.reduce((n, l) => n + l.credit, 0);
      assert.equal(sum("debit"), Math.round(debit * 100) / 100);
      assert.equal(sum("credit"), Math.round(credit * 100) / 100);
    }
    const sub = whole.subAccounts;
    const alpha = sub.rows.find((r) => r.name === "Alpha Trading");
    const zulu = sub.rows.find((r) => r.name === "Zulu Stores");
    assert.deepEqual([alpha.opening, alpha.debit, alpha.closing], [1000, 250, 1250], "opening is what came before the period");
    assert.deepEqual([zulu.opening, zulu.debit, zulu.closing], [400, 75, 475]);
    assert.equal(sub.unassigned.debit, 75, "the journal with no customer is its own row");
    assert.deepEqual(sub.rows.map((r) => r.name), ["Alpha Trading", "Zulu Stores"], "sorted by name");

    assert.equal(whole.lines.filter((l) => !l.partyId).length, 1, "invoice and receipt lines carry their customer from the source document; only the legacy line has none");
    // grouped lines: every group's balance runs from its own opening to its own closing
    const { groupLedgerLines } = await import("../src/lib/ledger-sub-accounts.ts");
    const groups = groupLedgerLines(whole.account.type, whole.lines.map((l) => ({ ...l, kind: l.source })), sub);
    assert.equal(groups.reduce((n, g) => n + g.lines.length, 0), whole.lines.length, "no line is lost or repeated");
    for (const g of groups) assert.equal(g.lines.at(-1)?.balance ?? g.row.opening, g.row.closing);
  });
});

test("a vendor account lists the vendors of its bills; an empty period gives nothing to show", async () => {
  await withBooks(async () => {
    const ap = String((await booksQuery("select code from accounts where lower(name) like 'accounts payable%' order by code limit 1"))[0].code);
    const empty = await ledger({ code: ap, from: "2026-01-01", to: "2026-12-31", subAccounts: true });
    assert.deepEqual(empty.subAccounts.rows, []);
    assert.equal(empty.subAccounts.unassigned, null);
    ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-11-03", paymentMethod: "CREDIT", chargeType: "EXPENSE", items: [{ description: "Rent", quantity: 1, unitPrice: 600, amount: 600, vatAmount: 0 }] }));
    const answer = await ledger({ code: ap, from: "2026-11-01", to: "2026-11-30", subAccounts: true });
    assert.equal(answer.subAccounts.rows.length, 1);
    const row = answer.subAccounts.rows[0];
    assert.deepEqual([row.name, row.side, row.opening, row.credit, row.closing], ["Beta Supplies", "supplier", 0, 600, 600]);
    assert.equal(answer.subAccounts.unassigned, null);
    assert.equal(answer.closing, 600);
  });
});

test("the summary table and the grouped lines reach the print, PDF and Excel text", async () => {
  const { statementDocument, reportDocumentHtml } = await import("../src/lib/statement-layout.ts");
  const { finishSubAccounts } = await import("../src/lib/ledger-sub-accounts.ts");
  const sub = finishSubAccounts("ASSET", [
    { partyId: "c1", side: "customer", name: "Alpha <b>Trading</b>", openDebit: 100, openCredit: 0, debit: 50, credit: 20 },
    { partyId: "c2", side: "customer", name: "Zulu", openDebit: 0, openCredit: 0, debit: 30, credit: 0 },
  ], { opening: 130, debit: 80, credit: 20 });
  assert.equal(sub.unassigned?.opening, 30, "what no customer owns is its own row");
  const lines = [
    { date: "2026-11-02", no: "1", kind: "Invoice", debit: 50, credit: 0, balance: 150, partyId: "c1" },
    { date: "2026-11-03", no: "2", kind: "Receipt", debit: 0, credit: 20, balance: 130, partyId: "c1" },
    { date: "2026-11-04", no: "3", kind: "Invoice", debit: 30, credit: 0, balance: 160, partyId: "c2" },
  ];
  const input = { title: "Account statement", company: { company_name: "X", currency: "KES" }, party: { code: "2000", name: "AR" }, from: "2026-11-01", to: "2026-11-30", currency: "KES", opening: 130, closing: 190, lines, reportKey: "account-statement" };
  const summary = reportDocumentHtml(statementDocument({ ...input, subAccounts: { mode: "summary", type: "ASSET", ...sub } }));
  assert.match(summary, /Sub-accounts/);
  assert.match(summary, /Alpha &lt;b&gt;Trading&lt;\/b&gt;/, "names are escaped");
  assert.doesNotMatch(summary, /<b>Trading/);
  const grouped = reportDocumentHtml(statementDocument({ ...input, subAccounts: { mode: "grouped", type: "ASSET", ...sub } }));
  assert.match(grouped, /Total — Alpha/);
  assert.match(grouped, /No sub-account/);
  assert.doesNotMatch(reportDocumentHtml(statementDocument(input)), /Sub-accounts|Total — /, "off: the statement is unchanged");
});
