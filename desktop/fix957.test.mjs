// Fix 957: withholding tax on receipts and vendor payments. Real books server, real bundle, real handlers.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix957-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix957-"));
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
async function activate(patch = {}, rates = [RATE("Standard", 16), RATE("Drinks", 16), RATE("Exempt", 0, "exempt")]) {
  const old = await booksQuery("select id, name from tax_rates");
  const list = rates.map((r) => ({ ...r, id: old.find((o) => o.name === r.name)?.id || "" }));
  return run("general-tax.saveGeneralTax", { ...BASE, ...patch, rateList: list, removedRates: old.filter((o) => !list.some((r) => r.id === o.id)).map((o) => o.id) });
}
const line = (description, quantity, unitPrice, more = {}) => ({ description, quantity, unitPrice, amount: quantity * unitPrice, vatAmount: 0, ...more });
const invoice = (items, extra = {}) => run("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-12-05", paymentMethod: "CREDIT", items, ...extra });
const last = async (table) => (await booksQuery(`select to_jsonb(d) as d from ${table} d order by created_at desc limit 1`))[0].d;
const WHT = { id: "w1", name: "Withholding tax", pct: 2, base: "net", scope: "both" };
const INCOME = { id: "w2", name: "Income tax kept", pct: 5, base: "net", scope: "sales" };
const bill = (items, extra = {}) => run("purchases.savePurchase", { supplierId: "s1", purchaseDate: "2026-12-05", supplierInvNo: "B-1", paymentMethod: "CREDIT", chargeType: "EXPENSE", items, ...extra });
const receipt = (extra) => run("sales.saveReceipt", { customerId: "c1", receiptDate: "2026-12-10", paymentMethod: "CASH", cashAccount: "1002", description: "Paid", ...extra });
const payment = (extra) => run("purchases.saveVendorPayment", { supplierId: "s1", paymentDate: "2026-12-10", paymentMethod: "CASH", cashAccount: "1002", description: "Paid", ...extra });
const num = async (table, col, id) => Number((await booksQuery(`select ${col} as n from ${table} where id = $1`, [id]))[0].n);
/** The live journal of a voucher: account -> debit less credit. */
const journal = async (type, id) => Object.fromEntries((await booksQuery(
  "select a.code, sum(l.debit - l.credit)::float8 n from vouchers v join voucher_lines l on l.voucher_id = v.id join accounts a on a.id = l.account_id where v.source_type = $1 and v.source_id = $2 and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = '' group by a.code order by a.code", [type, id])).map((r) => [r.code, r.n]));

test("Fix 957: the setup makes the accounts of a tax kept back, also for a company without a tax, and never takes another account", async () => {
  await withGeneralBooks(async () => {
    good(await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, withholding: [WHT, INCOME] }));
    const made = await booksQuery("select code, name, type, report_group from accounts where code in ('2031','2032','6031','6032') order by code");
    assert.deepEqual(made.map((a) => [a.code, a.name, a.type, a.report_group]), [
      ["2031", "Withholding tax kept back by customers", "ASSET", "asset.current.tax"],
      ["2032", "Income tax kept kept back by customers", "ASSET", "asset.current.tax"],
      ["6031", "Withholding tax kept back from vendors", "LIABILITY", "liability.current.tax"],
    ], "the vendor account of a tax used on customers only is not made");
    await booksQuery("insert into accounts (id, code, name, type, is_active) values ('loan', '2099', 'Loan to a friend', 'ASSET', true)");
    const taken = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, withholding: [{ ...WHT, asset: "2099" }] });
    assert.match(JSON.stringify(taken.json), /Account 2099 \(Loan to a friend\) is already used for something else/);
    const twice = await run("general-tax.saveGeneralTax", { ...GENERAL_OFF, withholding: [WHT, { ...INCOME, asset: "2031" }] });
    assert.match(JSON.stringify(twice.json), /Account 2031 is chosen for both/);
    good(await receipt({ amount: 98, discountAmount: 2, advanceAck: 100, withheld: [{ id: "w1", amount: 2 }] }));
    assert.deepEqual(await journal("Receipt", (await last("receipts")).id), { 1002: 98, 2000: -100, 2031: 2 });
  });
});

test("Fix 957: a customer keeps tax back: the invoice is paid in full, each tax is on its own account; certificate, edit, delete", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ withholding: [WHT, INCOME] }));
    good(await invoice([line("Service", 1, 1000)]));
    const inv = await last("invoices");
    assert.equal(inv.total_amount, 1160);
    const open = good(await run("sales.customerInvoices", { customerId: "c1", allocationIds: [] }, "user-admin", "GET"));
    assert.deepEqual([open[0].net, open[0].tax, open[0].total], [1000, 160, 1160]);
    // 1160 = 1080 cash + 10 discount + 20 withholding tax + 50 income tax
    const lines = [{ id: "w1", amount: 20 }, { id: "w2", amount: 50, cert: "IT-7", certDate: "2026-12-09" }];
    const saved = good(await receipt({ allocations: [{ id: inv.id, amount: 1160 }], amount: 1080, discountAmount: 80, withheld: lines }));
    assert.deepEqual(await journal("Receipt", saved.id), { 1002: 1080, 11016: 10, 2000: -1160, 2031: 20, 2032: 50 });
    assert.deepEqual([await num("invoices", "balance", inv.id), await num("customers", "balance", "c1")], [0, 0]);
    const got = good(await run("sales.getReceipt", { id: saved.id }, "user-admin", "GET"));
    assert.deepEqual([got.discountAmount, got.whtAmount, got.withheld.map((w) => [w.name, w.amount, w.cert])], [80, 70, [["Withholding tax", 20, ""], ["Income tax kept", 50, "IT-7"]]]);
    const stmt = good(await run("ledger.statementReport", { customerId: "c1", from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.equal(stmt.closing, 0);
    const reg = good(await run("books-report.booksReport", { kind: "receipts", from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.deepEqual([reg.register.amount, reg.register.discount, reg.register.withheld], [1080, 10, 70]);

    // the certificate number arrives later: no journal, no balance moves
    const vouchers = async () => (await booksQuery("select count(*)::int n from vouchers"))[0].n;
    const before = await vouchers();
    good(await run("withholding.saveWhtCertificate", { kind: "receipt", id: saved.id, taxId: "w1", no: "WH-55", date: "2027-01-08" }));
    assert.equal(await vouchers(), before);
    const long = await run("withholding.saveWhtCertificate", { kind: "receipt", id: saved.id, taxId: "w1", no: "9".repeat(41) });
    assert.match(JSON.stringify(long.json), /up to 40 characters/);
    const rep = good(await run("withholding.withholdingReport", { from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.deepEqual(rep.rows.map((r) => [r.no, r.documents, r.tax, r.settled, r.amount, r.cert, r.certDate]), [[saved.receiptNo, inv.invoice_no, "Withholding tax", 1160, 20, "WH-55", "2027-01-08"], [saved.receiptNo, inv.invoice_no, "Income tax kept", 1160, 50, "IT-7", "2026-12-09"]]);
    assert.deepEqual(rep.balances.map((b) => [b.code, b.side, b.balance]), [["2031", "sales", 20], ["2032", "sales", 50], ["6031", "purchases", 0]]);

    // saving the same receipt again changes nothing; an older window that sends no list keeps it; a changed figure posts again
    const same = { id: saved.id, originalReceiptNo: saved.receiptNo, receiptNo: saved.receiptNo, invoiceId: inv.id, amount: 1080, discountAmount: 80 };
    good(await receipt({ ...same, withheld: [{ id: "w1", amount: 20, cert: "WH-55", certDate: "2027-01-08" }, lines[1]] }));
    good(await receipt(same));
    assert.equal(await vouchers(), before);
    assert.deepEqual(good(await run("sales.getReceipt", { id: saved.id }, "user-admin", "GET")).withheld.map((w) => w.cert), ["WH-55", "IT-7"]);
    good(await receipt({ ...same, amount: 1090, discountAmount: 70, withheld: [{ id: "w1", amount: 20 }, { id: "w2", amount: 50 }] }));
    assert.deepEqual(await journal("Receipt", saved.id), { 1002: 1090, 2000: -1160, 2031: 20, 2032: 50 });

    // the income tax leaves the setup: the saved receipt keeps its name and account, a new one is refused
    good(await activate({ withholding: [WHT] }));
    good(await receipt({ ...same, amount: 1100, discountAmount: 60, withheld: [{ id: "w1", amount: 20 }, { id: "w2", amount: 40 }] }));
    assert.deepEqual(await journal("Receipt", saved.id), { 1002: 1100, 2000: -1160, 2031: 20, 2032: 40 });
    assert.match(JSON.stringify((await receipt({ amount: 5, discountAmount: 5, advanceAck: 10, withheld: [{ id: "w2", amount: 5 }] })).json), /not in the tax setup/);
    assert.match(JSON.stringify((await receipt({ amount: 5, discountAmount: 1, advanceAck: 6, withheld: [{ id: "w1", amount: 2 }] })).json), /more than what is settled without cash/);

    const print = good(await run("sales.getPrintDoc", { kind: "receipt", id: saved.id }, "user-admin", "GET"));
    assert.deepEqual(print.doc.withheld.map((w) => [w.name, w.amount]), [["Withholding tax", 20], ["Income tax kept", 40]]);
    // the Community Edition has no ready Hi-Sec PIN
    const { hashPassword } = await import("../src/lib/password.ts");
    await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]);
    good(await run("sales.deleteReceipt", { id: saved.id, hiSecPin: "5555" }));
    assert.deepEqual([await bal("2031"), await bal("2032"), await bal("1002"), await num("invoices", "balance", inv.id), await num("customers", "balance", "c1")], [0, 0, 0, 1160, 1160]);
    assert.equal(await tbZero(), true);
  });
});

test("Fix 957: we keep tax back from a vendor; a bounced cheque takes the tax kept back with it", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ withholding: [WHT] }));
    good(await bill([line("Rent", 1, 500)]));
    const p = await last("purchases");
    assert.equal(p.total_amount, 580);
    const paid = good(await payment({ allocations: [{ id: p.id, amount: 580 }], amount: 570, discountAmount: 10, withheld: [{ id: "w1", amount: 10, cert: "OUT-1" }] }));
    assert.deepEqual(await journal("VendorPayment", paid.id), { 1002: -570, 5000: 580, 6031: -10 });
    assert.deepEqual([await num("purchases", "balance", p.id), await num("suppliers", "balance", "s1")], [0, 0]);
    const rep = good(await run("withholding.withholdingReport", { from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.deepEqual(rep.rows.map((r) => [r.kind, r.documents, r.amount, r.cert]), [["payment", "B-1", 10, "OUT-1"]]);
    assert.equal(rep.balances.find((b) => b.code === "6031").balance, 10);

    good(await invoice([line("Service", 1, 1000)]));
    const inv = await last("invoices");
    const cheque = good(await receipt({ paymentMethod: "PDC", cashAccount: "2003", chequeNo: "77", chequeDate: "2026-12-20", allocations: [{ id: inv.id, amount: 1160 }], amount: 1130, discountAmount: 30, withheld: [{ id: "w1", amount: 20 }] }));
    const draft = good(await run("pdc.pdcDraftJournal", { kind: "receivable", id: cheque.id, action: "BOUNCED" }));
    const parts = Object.fromEntries(draft.lines.filter((l) => l.credit).map((l) => [l.code, l.credit]));
    assert.deepEqual([parts["2031"], parts["11016"], draft.lines.find((l) => l.debit).debit], [20, 10, 1160]);
    good(await run("ledger.saveJournal", { ...draft, date: "2026-12-21" }));
    assert.deepEqual([await bal("2031"), await bal("11016"), await num("invoices", "balance", inv.id), await num("customers", "balance", "c1")], [0, 0, 1160, 1160]);
    assert.equal(await tbZero(), true);
    const after = good(await run("withholding.withholdingReport", { from: "2026-12-01", to: "2026-12-31" }, "user-admin", "GET"));
    assert.deepEqual(after.rows.map((r) => r.kind), ["payment"], "a bounced cheque kept nothing back");
  });
});

test("Fix 957: a user who may only look cannot write a certificate; in a closed year the certificate is the only thing that can change", async () => {
  await withGeneralBooks(async () => {
    good(await activate({ withholding: [WHT] }));
    good(await receipt({ amount: 98, discountAmount: 2, advanceAck: 100, withheld: [{ id: "w1", amount: 2 }] }));
    const id = (await last("receipts")).id;
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-view','user-view','view','View','VIEWER','{}',true,'plain$x')");
    const refused = await run("withholding.saveWhtCertificate", { kind: "receipt", id, taxId: "w1", no: "X" }, "user-view");
    assert.equal(refused.json.ok, false);
    assert.equal((await last("receipts")).wht_certs, null);
    await booksQuery("update year_end_config set enabled = true, confirmed = true, first_date = '2026-01-01', equity_code = '9000' where id = 'company'");
    await booksQuery("insert into year_end_periods (id, start_date, end_date, status, revision, close_id) values ('2026-01-01', '2026-01-01', '2026-12-31', 'CLOSED', 1, 'c')");
    good(await run("withholding.saveWhtCertificate", { kind: "receipt", id, taxId: "w1", no: "LATE-1" }));
    assert.deepEqual(JSON.parse((await last("receipts")).wht_certs), { w1: { no: "LATE-1", date: "" } });
    await assert.rejects(booksQuery("update receipts set wht_amount = 1 where id = $1", [id]), /closed/);
  });
});
