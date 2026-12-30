// Fix 958: the tax return of a General company. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix958-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix958-"));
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

const good = (r) => { assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json.value; };
const RATE = (name, pct, category = "standard", id = "") => ({ id, name, pct: String(pct), category, code: "", label: "", scope: "both", authority: "", exemptReason: "", validFrom: "", validTo: "", active: true });
const BASE = { ...GENERAL_OFF, taxOn: true, taxName: "VAT", taxIdLabel: "TIN" };
async function activate(patch = {}, rates = [RATE("Standard", 16), RATE("Drinks", 16), RATE("Exempt", 0, "exempt")]) {
  const old = await booksQuery("select id, name from tax_rates");
  const list = rates.map((r) => ({ ...r, id: old.find((o) => o.name === r.name)?.id || "" }));
  return run("general-tax.saveGeneralTax", { ...BASE, ...patch, rateList: list, removedRates: old.filter((o) => !list.some((r) => r.id === o.id)).map((o) => o.id) });
}
const line = (description, quantity, unitPrice, more = {}) => ({ description, quantity, unitPrice, amount: quantity * unitPrice, vatAmount: 0, ...more });
const invoice = (items, extra = {}) => run("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-12-05", paymentMethod: "CREDIT", items, ...extra });
const last = async (table) => (await booksQuery(`select to_jsonb(d) as d from ${table} d order by created_at desc limit 1`))[0].d;
const bill = (items, extra = {}) => run("purchases.savePurchase", { supplierId: "s1", purchaseDate: "2026-12-05", supplierInvNo: "B-1", paymentMethod: "CREDIT", chargeType: "EXPENSE", items, ...extra });
/** The live journal of a voucher: account -> debit less credit. */
const journal = async (type, id) => Object.fromEntries((await booksQuery(
  "select a.code, sum(l.debit - l.credit)::float8 n from vouchers v join voucher_lines l on l.voucher_id = v.id join accounts a on a.id = l.account_id where v.source_type = $1 and v.source_id = $2 and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = '' group by a.code order by a.code", [type, id])).map((r) => [r.code, r.n]));

const bal2 = async (code) => Number((await booksQuery("select coalesce(sum(l.debit - l.credit), 0)::float8 n from voucher_lines l join accounts a on a.id = l.account_id where a.code = $1", [code]))[0].n.toFixed(2));
const BOXES = [
  { no: "1", text: "Sales with tax", src: "sales-tax" }, { no: "2", text: "Tax on sales", src: "out" }, { no: "3", text: "Exempt sales", src: "sales-exempt" },
  { no: "4", text: "Purchases with tax", src: "buy-tax" }, { no: "5", text: "Tax claimed back", src: "in" }, { no: "6", text: "To pay", src: "calc", calc: "2 - 5" },
];
const RET = { months: 1, startMonth: 1, dueDays: 20, since: "2026-09-01", whole: false, boxes: BOXES, payBox: "6", account: "6015" };
let nr = 0;
const rid = () => `request-${(nr += 1)}-${Date.now()}`;
const list = async () => good(await run("general-return.listGeneralReturns", {}, "user-admin", "GET"));
const view = async (from, to) => good(await run("general-return.getGeneralReturn", { from, to }, "user-admin", "GET"));
const send = (v, extra = {}) => run("general-return.sendGeneralReturn", { requestId: rid(), from: v.from, to: v.to, date: "2026-11-05", reference: `R-${v.from}`, token: v.token, ...extra });
const pay = (id, amount, extra = {}) => run("general-return.payGeneralReturn", { requestId: rid(), id, date: "2026-11-10", amount, accountCode: "1002", reference: `P-${nr}`, ...extra });
const figures = (v) => Object.fromEntries(Object.entries(v.values));
const rate = async (name) => (await booksQuery("select id from tax_rates where name = $1", [name]))[0].id;
const pin = async () => { const { hashPassword } = await import("../src/lib/password.ts"); await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]); };
const text = (r) => JSON.stringify(r.json);

test("Fix 958: a period is worked out, marked as sent, paid and locked; its journal empties the tax accounts", async () => {
  await withGeneralBooks(async () => {
    await pin();
    good(await activate({ taxReturn: RET }));
    const exempt = await rate("Exempt");
    good(await invoice([line("Item A", 10, 100), line("Rice", 1, 50, { taxRateId: exempt })], { invoiceDate: "2026-10-05" }));
    const inv = await last("invoices");
    assert.deepEqual([inv.subtotal, inv.vat_amount], [1050, 160]);
    good(await bill([line("Paper", 4, 100)], { purchaseDate: "2026-10-08" }));
    // two of ten come back in the same month: value and tax go down
    const items = await booksQuery("select id from invoice_items where invoice_id = $1 order by sort_order", [inv.id]);
    good(await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: "2026-10-20", reason: "Returned", amount: 232, vatAmount: 32, items: [{ invoiceItemId: items[0].id, description: "Item A", quantity: 2, unitPrice: 100, amount: 200, vatAmount: 32 }] }));

    const rows = (await list()).rows;
    assert.ok(rows.length >= 4, "September to today");
    assert.deepEqual(rows.find((r) => r.from === "2026-10-01"), { from: "2026-10-01", to: "2026-10-31", due: "2026-11-20", state: "late", sent: null });
    assert.equal(rows[0].state, "open", "the period of today is not finished");

    const v = await view("2026-10-01", "2026-10-31");
    assert.deepEqual(figures(v), { "sales-tax": 800, out: 128, "sales-exempt": 50, "buy-tax": 400, in: 64 });
    assert.deepEqual([v.booked, v.expected, v.credit], [64, 64, 0]);
    assert.deepEqual(v.blockers, []);
    assert.match(v.warnings.join(" "), /An earlier period is not sent yet, the oldest is/);

    // a credit note on an invoice without tax stays with the exempt sales
    good(await invoice([line("Rice", 1, 90, { taxRateId: exempt })], { invoiceDate: "2026-09-05" }));
    const free = await last("invoices");
    const [row] = await booksQuery("select id from invoice_items where invoice_id = $1", [free.id]);
    await booksQuery("update invoice_items set tax_rate_id = null where id = $1", [row.id]);
    await booksQuery("update invoices set tax_rate_id = null, vat_kind = 'EXEMPT' where id = $1", [free.id]);
    good(await run("sales.saveCreditNote", { customerId: "c1", invoiceId: free.id, creditDate: "2026-09-20", reason: "Returned", amount: 30, vatAmount: 0, items: [{ invoiceItemId: row.id, description: "Rice", quantity: 1 / 3, unitPrice: 90, amount: 30, vatAmount: 0 }] }));
    assert.equal((await view("2026-09-01", "2026-09-30")).values["sales-exempt"], 60);

    assert.match(text(await send(v, { token: "x" })), /The books changed since you opened this return/);
    assert.match(text(await send(v, { date: "2026-10-20" })), /sent after its period ends/);
    assert.match(text(await send(v, { filed: 70 })), /The return says 70\.00, the books say 64\.00\. Choose the account for the difference of 6\.00/);
    const twice = rid();
    const sent = good(await send(v, { requestId: twice }));
    good(await send(v, { requestId: twice }));
    assert.equal((await booksQuery("select count(*)::int n from tax_return_settlements"))[0].n, 1, "the same press twice makes one return");
    assert.deepEqual([sent.sent.net, sent.sent.due, sent.sent.status], [64, 64, "To pay"]);
    assert.deepEqual(await journal("TaxReturnSettlement", sent.sent.id), { 6014: 128, 2010: -64, 6015: -64 });
    assert.deepEqual([await bal2("6014"), await bal2("2010"), await bal2("6015")], [0, 0, -64]);
    assert.ok(await tbZero());
    assert.match(text(await send(v)), /already sent/);
    const report = good(await run("general-tax.generalTaxReport", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET"));
    assert.deepEqual([report.reconcile.otherOutput, report.reconcile.otherInput], [0, 0], "the journal of the return is no tax of November");

    assert.match(text(await pay(sent.sent.id, 100)), /Only 64\.00 is left to pay/);
    assert.match(text(await pay(sent.sent.id, 10, { accountCode: "6014" })), /Choose the cash or bank account/);
    const part = good(await pay(sent.sent.id, 24));
    assert.deepEqual([part.sent.status, part.sent.due], ["Partly paid", 40]);
    const all = good(await pay(sent.sent.id, 40));
    assert.deepEqual([all.sent.status, all.sent.due, all.sent.payments.length, await bal2("6015"), await bal2("1002")], ["Paid", 0, 2, 0, -64]);

    // the period is locked: the PIN is asked, and the sent return shows what changed
    const late = await invoice([line("Late", 1, 10)], { invoiceDate: "2026-10-30" });
    assert.match(text(late), /FILED_PERIOD: The tax return for 2026-10-01 to 2026-10-31/);
    good(await invoice([line("Late", 1, 10)], { invoiceDate: "2026-10-30", filedPeriodPin: "5555" }));
    const again = await view("2026-10-01", "2026-10-31");
    assert.deepEqual(again.sent.changed.map((c) => [c.no, c.sent, c.now]), [["1", 800, 810], ["2", 128, 129.6]]);
    assert.equal(again.sent.boxes[1].value, 128, "the sent figures stay");
    const nov = await view("2026-11-01", "2026-11-30");
    assert.equal(nov.booked, 0);
    assert.match(nov.warnings.join(" "), /still hold 1\.60 from before/);

    // undo: payments first, with a reason and the PIN; the journal page cannot take the journal away
    const undo = (extra) => run("general-return.undoGeneralReturn", { id: sent.sent.id, reason: "Wrong month", pin: "5555", ...extra });
    assert.match(text(await undo()), /Undo the payments of this return first/);
    assert.match(text(await undo({ paymentId: all.sent.payments[0].id, pin: "1111" })), /Wrong Hi-Sec PIN/);
    assert.match(text(await undo({ paymentId: all.sent.payments[0].id, reason: "no" })), /Type the reason/);
    const v1 = (await booksQuery("select journal_id from tax_return_settlements"))[0].journal_id;
    assert.match(text(await run("ledger.deleteJournal", { id: v1, hiSecPin: "5555" })), /Undo the return or its payment in Reports/);
    for (const p of all.sent.payments) good(await undo({ paymentId: p.id }));
    const opened = good(await undo());
    assert.equal(opened.sent, null);
    assert.equal(opened.booked, 65.6, "the late invoice is in the open period now");
    assert.deepEqual([await bal2("6014"), await bal2("6015"), await bal2("1002")], [-129.6, 0, 0]);
    good(await invoice([line("Free again", 1, 10)], { invoiceDate: "2026-10-30" }));
    const second = good(await send(await view("2026-10-01", "2026-10-31"), { reference: `R-2026-10-01` }));
    assert.equal(second.sent.net, 67.2);
    assert.equal((await booksQuery("select revision from tax_return_settlements"))[0].revision, 3, "the same record is used again");
    assert.ok(await tbZero());
  });
});

test("Fix 958: money back: the credit is used in the next return or paid back; whole numbers and a difference have their account", async () => {
  await withGeneralBooks(async () => {
    await pin();
    const boxes = [...BOXES.slice(0, 5), { no: "6", text: "Credit from before", src: "credit" }, { no: "7", text: "To pay", src: "calc", calc: "2 - 5 - 6" }];
    good(await activate({ taxReturn: { ...RET, boxes, payBox: "7" } }));
    good(await bill([line("Machine", 1, 1000)], { purchaseDate: "2026-09-08" }));
    good(await invoice([line("Item", 1, 300)], { invoiceDate: "2026-09-10" }));
    const sep = good(await send(await view("2026-09-01", "2026-09-30")));
    assert.deepEqual([sep.sent.net, sep.sent.status, sep.sent.due], [-112, "To get back", -112]);
    assert.deepEqual(await journal("TaxReturnSettlement", sep.sent.id), { 6014: 48, 2010: -160, 6015: 112 });
    good(await invoice([line("Item", 1, 1000)], { invoiceDate: "2026-10-10" }));
    const oct = await view("2026-10-01", "2026-10-31");
    assert.deepEqual([oct.booked, oct.credit, oct.expected, oct.values.credit], [160, 112, 48, 112]);
    const sent = good(await send(oct));
    assert.deepEqual([sent.sent.filed, sent.sent.net, sent.sent.due], [48, 160, 48], "160 for the period, 112 of it is the credit");
    assert.equal((await list()).rows.find((r) => r.from === "2026-09-01").sent.status, "Settled");
    good(await pay(sent.sent.id, 48));
    assert.equal(await bal2("6015"), 0);

    // whole numbers: the form says 26, the books 25.60
    good(await activate({ taxReturn: { ...RET, whole: true } }));
    good(await invoice([line("Item", 1, 160)], { invoiceDate: "2026-11-10" }));
    const nov = await view("2026-11-01", "2026-11-30");
    assert.equal(nov.expected, 25.6);
    assert.match(text(await send(nov, { date: "2026-12-05", diffAccount: "11046" })), /Type the reason of the difference/);
    const done = good(await send(nov, { date: "2026-12-05", diffAccount: "11046", reason: "Whole numbers on the form" }));
    assert.deepEqual([done.sent.filed, done.sent.net, done.sent.diff], [26, 26, 0.4]);
    assert.deepEqual(await journal("TaxReturnSettlement", done.sent.id), { 6014: 25.6, 11046: 0.4, 6015: -26 });
    // the sent return of October keeps its own boxes after the setup changed
    assert.deepEqual((await view("2026-10-01", "2026-10-31")).sent.boxes.map((b) => b.value), [1000, 160, 0, 0, 0, 112, 48]);

    // money back into the bank
    good(await run("general-return.undoGeneralReturn", { id: done.sent.id, reason: "Another try", pin: "5555" }));
    good(await bill([line("Machine", 1, 1000)], { purchaseDate: "2026-11-12", supplierInvNo: "B-2" }));
    const back = good(await send(await view("2026-11-01", "2026-11-30"), { date: "2026-12-05", diffAccount: "11046", reason: "Whole numbers on the form" }));
    assert.deepEqual([back.sent.net, back.sent.due], [-134, -134]);
    const got = good(await pay(back.sent.id, 134, { date: "2026-12-20" }));
    assert.deepEqual([got.sent.status, got.sent.payments[0].refund], ["Settled", true]);
    assert.deepEqual(await journal("TaxReturnPayment", got.sent.payments[0].id), { 1002: 134, 6015: -134 });
    assert.ok(await tbZero());
  });
});

test("Fix 958: extra taxes, journals by hand and accounts used for something else", async () => {
  await withGeneralBooks(async () => {
    await pin();
    const extras = [{ name: "Health levy", kind: "percent", value: 2.5, compound: false, scope: "both" }];
    const boxes = [{ no: "1", text: "VAT", src: "outacc:6014" }, { no: "2", text: "Levy", src: "outacc:6021" }, { no: "3", text: "VAT at 16", src: "out@Standard" }, { no: "4", text: "Claimed", src: "in" }, { no: "5", text: "By journal", src: "other-out" }, { no: "6", text: "To pay", src: "calc", calc: "1 + 2 - 4" }];
    good(await activate({ extras, taxReturn: { ...RET, boxes, payBox: "6" } }));
    // 6016 is a usual code of a split tax, but this company uses it for a loan
    await booksQuery("delete from accounts where code = '6016'");
    await booksQuery("insert into accounts (id, code, name, type, is_active, report_group) values ('loan16', '6016', 'Loan of a friend', 'LIABILITY', true, 'liability.current.other')");
    good(await invoice([line("Item", 1, 1000)], { invoiceDate: "2026-10-10" }));
    const inv = await last("invoices");
    good(await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: "2026-10-20", reason: "Price", amount: 118.5, vatAmount: 18.5 }));
    good(await run("ledger.saveJournal", { date: "2026-10-15", narration: "Loan", lines: [{ code: "1002", debit: 500 }, { code: "6016", credit: 500 }] }));
    good(await run("ledger.saveJournal", { date: "2026-10-16", narration: "Tax on import", lines: [{ code: "1002", debit: 7 }, { code: "6014", credit: 7 }] }));
    const v = await view("2026-10-01", "2026-10-31");
    assert.deepEqual(figures(v), { "outacc:6014": 151, "outacc:6021": 22.5, "out@Standard": 144, in: 0, "other-out": 7 });
    assert.deepEqual(v.clear.map((a) => [a.code, a.amount]), [["6014", 151], ["6021", 22.5]], "the loan is never touched");
    const sent = good(await send(v));
    assert.deepEqual(await journal("TaxReturnSettlement", sent.sent.id), { 6014: 151, 6021: 22.5, 6015: -173.5 });
    assert.equal(await bal2("6016"), -500);

    // a journal by hand that closed November already: the return is not posted a second time
    good(await invoice([line("Item", 1, 100)], { invoiceDate: "2026-11-10" }));
    good(await run("ledger.saveJournal", { date: "2026-12-04", narration: "Close November", lines: [{ code: "6014", debit: 16 }, { code: "6021", debit: 2.5 }, { code: "6015", credit: 18.5 }] }));
    const nov = await view("2026-11-01", "2026-11-30");
    assert.match(nov.blockers.join(" "), /Journal JV-\S+ already moved the tax of this period/);
    assert.match(text(await send(nov, { date: "2026-12-05" })), /Delete that journal/);
  });
});

test("Fix 958: the setup is checked, a viewer cannot send, and other companies do not have it", async () => {
  await withGeneralBooks(async () => {
    const wrong = async (patch, words) => assert.match(text(await activate({ taxReturn: { ...RET, ...patch } })), words);
    await wrong({ months: 5 }, /Tax return: Choose how often/);
    await wrong({ boxes: [{ no: "1", text: "To pay", src: "calc", calc: "2 - 3" }], payBox: "1" }, /Tax return, line 1: Box 2 must be above this one/);
    await wrong({ payBox: "9" }, /Choose the box with the amount to pay/);
    await wrong({ account: "6014" }, /Account 6014 is chosen for both/);
    await booksQuery("insert into accounts (id, code, name, type, is_active, report_group) values ('l9', '6099', 'Bank loan', 'LIABILITY', true, 'liability.current.other')");
    await wrong({ account: "6099" }, /Account 6099 \(Bank loan\) is already used for something else/);
    assert.deepEqual([(await list()).ready, (await list()).rows], [false, []]);
    assert.match(text(await run("general-return.getGeneralReturn", { from: "2026-10-01", to: "2026-10-31" }, "user-admin", "GET")), /The tax return is not set up/);
    good(await activate({ taxReturn: RET }));
    assert.equal((await booksQuery("select name from accounts where code = '6015'"))[0].name, (await import("../src/lib/tax/packs/gen/seed.ts")).GEN_SEED.chart.find((a) => a.code === "6015")?.name ?? "Tax payable (net)");
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-v','user-view','viewer','Viewer','VIEWER','{}',true,'plain$x')");
    const v = await view("2026-10-01", "2026-10-31");
    const refused = await run("general-return.sendGeneralReturn", { requestId: rid(), from: v.from, to: v.to, date: "2026-11-05", reference: "X", token: v.token }, "user-view");
    assert.notEqual(refused.json.ok, true);
    assert.equal((await booksQuery("select count(*)::int n from tax_return_settlements"))[0].n, 0);
    // a period without tax can be sent too: no journal
    const nil = good(await send(v));
    assert.deepEqual([nil.sent.status, nil.sent.journalNo, nil.sent.net], ["Nothing to pay", "", 0]);
    await booksQuery("update settings set tax_regime = 'AE', country_code = 'AE' where id = 'company'");
    assert.match(text(await run("general-return.listGeneralReturns", {}, "user-admin", "GET")), /only for a General company/);
  });
});
