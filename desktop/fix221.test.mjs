// Fix 221: a NEW invoice / purchase bill paid by cheque (PDC) is saved as a credit document AND the real Receipt / Payment voucher by
// cheque is made in the same save. Real books server, real bundle, real handlers (same harness as server-fns-host.test.mjs).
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix221-bundle-"));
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
const n = async (sql, params = []) => Number((await booksQuery(sql, params))[0].n);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix221-"));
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

const line = { description: "Pen box", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 };
const invoice = (extra = {}) => ({ customerId: "c1", invoiceDate: "2026-10-24", items: [line], paymentMethod: "CHEQUE", ...extra });
const bill = (extra = {}) => ({ supplierId: "s1", supplierInvNo: "SUP-1", purchaseDate: "2026-10-24", items: [{ ...line, description: "Paper" }], paymentMethod: "CHEQUE", chargeType: "EXPENSE", ...extra });
const cheque = { cashAccount: "1005", chequeNo: "445566", chequeDate: "2026-12-01" };

async function trialBalanceIsZero() {
  const r = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
  return Math.abs(Number(r.d) - Number(r.c)) < 0.005;
}

test("sales: a new invoice paid by cheque is a credit invoice plus the real Receipt by cheque, pending in the PDC register", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice(cheque));
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const { id, invoiceNo, receiptId, receiptNo } = saved.json.value;
    assert.ok(receiptId && receiptNo, "the receipt is made in the same save");
    const inv = (await booksQuery("select payment_method, paid_amount, balance, status, cash_account, total_amount from invoices where id=$1", [id]))[0];
    assert.equal(inv.payment_method, "CREDIT", "the invoice itself is on credit; the cheque is the receipt");
    assert.equal(Number(inv.total_amount), 105);
    assert.equal(Number(inv.paid_amount), 105);
    assert.equal(Number(inv.balance), 0);
    assert.equal(inv.status, "PAID");
    assert.equal(inv.cash_account, null);
    const rec = (await booksQuery("select *, cheque_date::text as cd from receipts where id=$1", [receiptId]))[0];
    assert.equal(rec.invoice_id, id);
    assert.equal(Number(rec.amount), 105);
    assert.equal(rec.payment_method, "PDC");
    assert.equal(rec.cash_account, "1005");
    assert.equal(rec.cheque_no, "445566");
    assert.equal(rec.cd, "2026-12-01");
    assert.equal(rec.pdc_status, "PENDING");
    assert.equal(rec.receipt_no, receiptNo);
    assert.match(receiptNo, /^RV/);
    assert.match(String(rec.description), /Invoice .*Chq445566/);
    assert.equal(Number((await booksQuery("select balance from customers where id='c1'"))[0].balance), 0, "invoice +105, receipt -105");
    // journals: the receipt debits the PDC account, the customer account is cleared, books balance
    const pdc = (await booksQuery("select coalesce(sum(vl.debit - vl.credit),0) as net from voucher_lines vl join accounts a on a.id = vl.account_id where a.code='1005'"))[0];
    assert.equal(Number(pdc.net), 105);
    assert.equal(await trialBalanceIsZero(), true);
    // the register shows it and a staff member can read it there
    const reg = await run("pdc.listPdc", { kind: "receivable", view: "pending" }, "user-admin", "GET");
    assert.equal(reg.json.ok, true, JSON.stringify(reg.json));
    assert.ok(JSON.stringify(reg.json.value).includes("445566"), "the cheque is in the PDC register");
    // a second Save of the saved invoice does not make a second receipt
    const again = await run("sales.saveInvoice", invoice({ ...cheque, id, invoiceNo }));
    assert.equal(await n("select count(*) as n from receipts where invoice_id=$1", [id]), 1, JSON.stringify(again.json));
    // delete is refused until the receipt is removed (same rule as an invoice with a receipt typed by hand)
    const del = await run("sales.deleteInvoice", { id, hiSecPin: "x" });
    assert.equal(del.json.ok, false);
    assert.equal(await n("select count(*) as n from invoices where id=$1", [id]), 1);
  });
});

test("sales: missing cheque details, missing PDC account save nothing; a user without the receipts permission can take the cheque with the invoice (Fix 863)", async () => {
  await withBooks(async () => {
    const before = async () => [await n("select count(*) as n from invoices"), await n("select count(*) as n from receipts"), await n("select count(*) as n from vouchers")];
    const start = await before();
    const noNumber = await run("sales.saveInvoice", invoice({ cashAccount: "1005", chequeDate: "2026-12-01" }));
    assert.equal(noNumber.json.ok, false);
    assert.match(JSON.stringify(noNumber.json), /Cheque Number and Cheque Date/);
    const noDate = await run("sales.saveInvoice", invoice({ cashAccount: "1005", chequeNo: "1" }));
    assert.equal(noDate.json.ok, false);
    const noAccount = await run("sales.saveInvoice", invoice({ chequeNo: "1", chequeDate: "2026-12-01" }));
    assert.equal(noAccount.json.ok, false);
    assert.match(JSON.stringify(noAccount.json), /PDC account/);
    assert.deepEqual(await before(), start, "nothing was saved by any refused save");
    const limited = await run("sales.saveInvoice", invoice(cheque), "user-limited");
    assert.equal(limited.json.ok, true, JSON.stringify(limited.json));
    assert.equal(await n("select count(*) as n from receipts"), 1);
    // the same user can still save an ordinary credit invoice
    const credit = await run("sales.saveInvoice", invoice({ paymentMethod: "CREDIT" }), "user-limited");
    assert.equal(credit.json.ok, true, JSON.stringify(credit.json));
    assert.equal(await n("select count(*) as n from receipts"), 1, "no receipt for a credit invoice");
  });
});

test("sales: cash, bank and card invoices are saved exactly as before (no receipt is made)", async () => {
  await withBooks(async () => {
    const saved = await run("sales.saveInvoice", invoice({ paymentMethod: "CASH", cashAccount: "1002" }));
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    assert.equal(saved.json.value.receiptId, undefined);
    assert.equal(await n("select count(*) as n from receipts"), 0);
    const inv = (await booksQuery("select payment_method, paid_amount, status from invoices where id=$1", [saved.json.value.id]))[0];
    assert.equal(inv.payment_method, "CASH");
    assert.equal(inv.status, "PAID");
  });
});

test("sales: when the company types receipt numbers by hand, the cheque invoice needs one and uses it", async () => {
  await withBooks(async () => {
    await booksQuery("update settings set receipt_numbering = 'MANUAL' where id = 'company'");
    const start = await n("select count(*) as n from invoices");
    const missing = await run("sales.saveInvoice", invoice(cheque));
    assert.equal(missing.json.ok, false);
    assert.match(JSON.stringify(missing.json), /Receipt number is required/);
    assert.equal(await n("select count(*) as n from invoices"), start, "the invoice is rolled back with the receipt");
    const typed = await run("sales.saveInvoice", invoice({ ...cheque, receiptNo: "77" }));
    assert.equal(typed.json.ok, true, JSON.stringify(typed.json));
    assert.match(typed.json.value.receiptNo, /77$/);
  });
});

test("purchase: a new bill paid by cheque is a credit bill plus the real Payment voucher (PV) by cheque, with the Print cheque link", async () => {
  await withBooks(async () => {
    const saved = await run("purchases.savePurchase", bill({ ...cheque, cashAccount: "6003" }));
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const { id, paymentId, paymentNo } = saved.json.value;
    assert.ok(paymentId && paymentNo);
    assert.match(paymentNo, /^PV/);
    const pur = (await booksQuery("select payment_method, paid_amount, balance, status, cash_account, total_amount from purchases where id=$1", [id]))[0];
    assert.equal(pur.payment_method, "CREDIT");
    assert.equal(Number(pur.total_amount), 105);
    assert.equal(Number(pur.paid_amount), 105);
    assert.equal(Number(pur.balance), 0);
    assert.equal(pur.status, "PAID");
    assert.equal(pur.cash_account, null);
    const pay = (await booksQuery("select *, cheque_date::text as cd from vendor_payments where id=$1", [paymentId]))[0];
    assert.equal(pay.purchase_id, id);
    assert.equal(Number(pay.amount), 105);
    assert.equal(pay.payment_method, "PDC");
    assert.equal(pay.cash_account, "6003");
    assert.equal(pay.cheque_no, "445566");
    assert.equal(pay.cd, "2026-12-01");
    assert.equal(pay.pdc_status, "PENDING");
    assert.equal(Number((await booksQuery("select balance from suppliers where id='s1'"))[0].balance), 0);
    assert.equal(await trialBalanceIsZero(), true);
    const reg = await run("pdc.listPdc", { kind: "payable", view: "pending" }, "user-admin", "GET");
    assert.ok(JSON.stringify(reg.json.value).includes("445566"), "the cheque is in the PDC register");
    // the saved bill hands its cheque payment to the screen (the Print cheque button)
    const read = await run("purchases.getPurchase", { id }, "user-admin", "GET");
    assert.equal(read.json.value.chequePayment.id, paymentId);
    assert.equal(read.json.value.chequePayment.paymentNo, paymentNo);
    assert.equal(read.json.value.chequePayment.chequeNo, "445566");
    // a bill without a cheque has none
    const credit = await run("purchases.savePurchase", bill({ paymentMethod: "CREDIT", supplierInvNo: "SUP-2" }));
    const readCredit = await run("purchases.getPurchase", { id: credit.json.value.id }, "user-admin", "GET");
    assert.equal(readCredit.json.value.chequePayment, null);
    // delete is refused until the payment is removed
    const del = await run("purchases.deletePurchase", { id, hiSecPin: "x" });
    assert.equal(del.json.ok, false);
  });
});

test("purchase: missing cheque details save nothing; cash bills are unchanged; a user without the payments permission can pay with the bill (Fix 863)", async () => {
  await withBooks(async () => {
    const start = [await n("select count(*) as n from purchases"), await n("select count(*) as n from vendor_payments")];
    const noNo = await run("purchases.savePurchase", bill({ cashAccount: "6003", chequeDate: "2026-12-01" }));
    assert.equal(noNo.json.ok, false);
    const noAccount = await run("purchases.savePurchase", bill({ chequeNo: "9", chequeDate: "2026-12-01" }));
    assert.equal(noAccount.json.ok, false);
    assert.match(JSON.stringify(noAccount.json), /PDC account/);
    assert.deepEqual([await n("select count(*) as n from purchases"), await n("select count(*) as n from vendor_payments")], start);
    const cash = await run("purchases.savePurchase", bill({ paymentMethod: "CASH", cashAccount: "1002", supplierInvNo: "SUP-3" }));
    assert.equal(cash.json.ok, true, JSON.stringify(cash.json));
    assert.equal(cash.json.value.paymentId, undefined);
    assert.equal(await n("select count(*) as n from vendor_payments"), 0);
    const limited = await run("purchases.savePurchase", bill({ ...cheque, cashAccount: "6003", supplierInvNo: "SUP-4" }), "user-limited");
    assert.equal(limited.json.ok, true, JSON.stringify(limited.json));
    assert.equal(await n("select count(*) as n from vendor_payments"), 1);
  });
});

test("Paid now and the voucher modules share RV and PV sequences and post to cash or bank once", async () => {
  await withBooks(async () => {
    const save = async (name, data, method = "POST") => {
      const res = await run(name, data, "user-admin", method);
      assert.equal(res.json.ok, true, JSON.stringify(res.json));
      return res.json.value;
    };
    await booksQuery("insert into items (id, code, name, unit, is_service, hsn_code) values ('service1', 'TS-1', 'Test service', 'NOS', true, '998599')");
    const saleItems = [{ ...line, itemId: "service1", description: "Test service" }];
    const creditSale = await save("sales.saveInvoice", invoice({ items: saleItems, paymentMethod: "CREDIT" }));
    const creditBill = await save("purchases.savePurchase", bill({ paymentMethod: "CREDIT" }));
    const rv = await save("sales.saveReceipt", {
      customerId: "c1", invoiceId: creditSale.id, receiptDate: "2026-10-24", amount: 105, paymentMethod: "CASH", cashAccount: "1002",
    });
    const pv = await save("purchases.saveVendorPayment", {
      supplierId: "s1", purchaseId: creditBill.id, paymentDate: "2026-10-24", amount: 105, paymentMethod: "CASH", cashAccount: "1002",
    });
    const paidSale = await save("sales.saveInvoice", invoice({ items: saleItems, settleNow: true, paymentMethod: "CASH", cashAccount: "1002" }));
    const paidBill = await save("purchases.savePurchase", bill({ settleNow: true, paymentMethod: "BANK_TRANSFER", cashAccount: "1001", supplierInvNo: "SUP-2" }));
    const suffix = (no) => Number(no.match(/\d+$/)?.[0]);
    assert.match(paidSale.receiptNo, /^RV/);
    assert.match(paidBill.paymentNo, /^PV/);
    assert.equal(suffix(paidSale.receiptNo), suffix(rv.receiptNo) + 1);
    assert.equal(suffix(paidBill.paymentNo), suffix(pv.paymentNo) + 1);
    const cardSale = await save("sales.saveInvoice", invoice({ items: saleItems, settleNow: true, paymentMethod: "CARD", cashAccount: "1001" }));
    assert.equal(suffix(cardSale.receiptNo), suffix(paidSale.receiptNo) + 1);

    const savedInvoice = await save("sales.getInvoice", { id: paidSale.id }, "GET");
    const savedPurchase = await save("purchases.getPurchase", { id: paidBill.id }, "GET");
    assert.deepEqual(savedInvoice.receiptVoucherNos, [paidSale.receiptNo]);
    assert.deepEqual(savedPurchase.paymentVoucherNos, [paidBill.paymentNo]);
    assert.equal(savedPurchase.chequePayment, null);
    for (const [table, id] of [["invoices", paidSale.id], ["invoices", cardSale.id], ["purchases", paidBill.id]]) {
      const [doc] = await booksQuery(`select payment_method, cash_account, paid_amount, balance, status from ${table} where id=$1`, [id]);
      assert.equal(doc.payment_method, "CREDIT");
      assert.equal(doc.cash_account, null);
      assert.equal(Number(doc.paid_amount), 105);
      assert.equal(Number(doc.balance), 0);
      assert.equal(doc.status, "PAID");
    }
    const moneyIn = async (ids, code) => Number((await booksQuery(
      `select coalesce(sum(l.debit - l.credit), 0) as net
       from vouchers v join voucher_lines l on l.voucher_id=v.id join accounts a on a.id=l.account_id
       where v.source_id = any($1::text[]) and a.code=$2`, [ids, code],
    ))[0].net);
    assert.equal(await moneyIn([paidSale.id, paidSale.receiptId], "1002"), 105);
    assert.equal(await moneyIn([paidBill.id, paidBill.paymentId], "1001"), -105);
    assert.equal(await moneyIn([cardSale.id, cardSale.receiptId], "1001"), 105);
    assert.equal(await trialBalanceIsZero(), true);

    await save("sales.saveInvoice", invoice({ id: paidSale.id, items: saleItems, paymentMethod: "CREDIT", notes: "Updated notes" }));
    await save("purchases.savePurchase", bill({ id: paidBill.id, supplierInvNo: "SUP-2", paymentMethod: "CREDIT", notes: "Updated notes" }));
    assert.equal(await n("select count(*) as n from receipts where invoice_id=$1", [paidSale.id]), 1);
    assert.equal(await n("select count(*) as n from vendor_payments where purchase_id=$1", [paidBill.id]), 1);
    assert.equal(await trialBalanceIsZero(), true);

    await booksQuery("update settings set einvoice_enabled=true, vat_trn='100111390000003', address='Test Street, Dubai', city='Dubai', trade_license_no='TEST-1', trade_license_type='TL', trade_license_authority='Dubai Economy' where id='company'");
    await booksQuery("update customers set trn='100111374700003', address='Test Avenue, Dubai', city='Dubai' where id='c1'");
    const cashXml = await save("ae-einvoice.einvoiceFile", { kind: "invoice", id: paidSale.id }, "GET");
    assert.deepEqual(cashXml.problems, []);
    assert.match(cashXml.xml, /<cbc:PaymentMeansCode>10<\/cbc:PaymentMeansCode>/);
    const creditXml = await save("ae-einvoice.einvoiceFile", { kind: "invoice", id: creditSale.id }, "GET");
    assert.deepEqual(creditXml.problems, []);
    assert.match(creditXml.xml, /<cbc:PaymentMeansCode>1<\/cbc:PaymentMeansCode>/);
  });
});

test("Paid now uses manual RV and PV numbers and rolls back when numbering fails; a user without the voucher permission can pay with the document (Fix 863)", async () => {
  await withBooks(async () => {
    await booksQuery("update settings set receipt_numbering='manual', vendor_payment_numbering='manual' where id='company'");
    const snapshot = async () => Promise.all(["invoices", "purchases", "receipts", "vendor_payments", "vouchers", "voucher_lines"].map(
      (table) => n(`select count(*) as n from ${table}`),
    ));
    const cash = { settleNow: true, paymentMethod: "CASH", cashAccount: "1002" };
    for (const [action, data, key, error] of [
      ["sales.saveInvoice", invoice(cash), "receiptNo", /Receipt number is required/],
      ["purchases.savePurchase", bill(cash), "paymentNo", /Payment number is required/],
    ]) {
      const start = await snapshot();
      const missing = await run(action, data);
      assert.equal(missing.json.ok, false);
      assert.match(JSON.stringify(missing.json), error);
      assert.deepEqual(await snapshot(), start);
      const limited = await run(action, { ...data, [key]: "77", supplierInvNo: "SUP-7" }, "user-limited");
      assert.equal(limited.json.ok, true, JSON.stringify(limited.json));
    }
    const sale = await run("sales.saveInvoice", invoice({ ...cash, receiptNo: "78" }));
    const buy = await run("purchases.savePurchase", bill({ ...cash, paymentNo: "78" }));
    assert.equal(sale.json.ok, true, JSON.stringify(sale.json));
    assert.equal(buy.json.ok, true, JSON.stringify(buy.json));
    assert.match(sale.json.value.receiptNo, /^RV.*78$/);
    assert.match(buy.json.value.paymentNo, /^PV.*78$/);
    const beforeDuplicates = await snapshot();
    const duplicateRv = await run("sales.saveInvoice", invoice({ ...cash, receiptNo: "78" }));
    const duplicatePv = await run("purchases.savePurchase", bill({ ...cash, paymentNo: "78", supplierInvNo: "SUP-2" }));
    assert.match(JSON.stringify(duplicateRv.json), /receipt number is already used/i);
    assert.match(JSON.stringify(duplicatePv.json), /payment number is already used/i);
    assert.deepEqual(await snapshot(), beforeDuplicates);
    assert.equal(await trialBalanceIsZero(), true);
  });
});

test("the cheque made with a sales invoice clears and bounces in the PDC register like any receipt: cleared keeps the invoice paid, bounced reopens it", async () => {
  await withBooks(async () => {
    const first = await run("sales.saveInvoice", invoice(cheque));
    const second = await run("sales.saveInvoice", invoice({ ...cheque, chequeNo: "778899", invoiceDate: "2026-10-25" }));
    assert.equal(first.json.ok && second.json.ok, true, JSON.stringify([first.json, second.json]));
    const post = async (receiptId, action) => {
      const draft = await run("pdc.pdcDraftJournal", { kind: "receivable", id: receiptId, action });
      assert.equal(draft.json.ok, true, JSON.stringify(draft.json));
      const posted = await run("ledger.saveJournal", draft.json.value);
      assert.equal(posted.json.ok, true, JSON.stringify(posted.json));
    };
    await post(first.json.value.receiptId, "CLEARED");
    assert.equal((await booksQuery("select pdc_status from receipts where id=$1", [first.json.value.receiptId]))[0].pdc_status, "CLEARED");
    assert.equal((await booksQuery("select status from invoices where id=$1", [first.json.value.id]))[0].status, "PAID");
    await post(second.json.value.receiptId, "BOUNCED");
    assert.equal((await booksQuery("select pdc_status from receipts where id=$1", [second.json.value.receiptId]))[0].pdc_status, "BOUNCED");
    const reopened = (await booksQuery("select paid_amount, balance, status from invoices where id=$1", [second.json.value.id]))[0];
    assert.equal(Number(reopened.paid_amount), 0);
    assert.equal(Number(reopened.balance), 105);
    assert.notEqual(reopened.status, "PAID");
    assert.equal(Number((await booksQuery("select balance from customers where id='c1'"))[0].balance), 105, "the bounced invoice is owed again");
    assert.equal(await trialBalanceIsZero(), true);
  });
});

test("the cheque made with a purchase bill clears and bounces in the PDC register like any payment", async () => {
  await withBooks(async () => {
    const first = await run("purchases.savePurchase", bill({ ...cheque, cashAccount: "6003" }));
    const second = await run("purchases.savePurchase", bill({ ...cheque, cashAccount: "6003", chequeNo: "112233", supplierInvNo: "SUP-9", purchaseDate: "2026-10-25" }));
    assert.equal(first.json.ok && second.json.ok, true, JSON.stringify([first.json, second.json]));
    const post = async (paymentId, action) => {
      const draft = await run("pdc.pdcDraftJournal", { kind: "payable", id: paymentId, action });
      assert.equal(draft.json.ok, true, JSON.stringify(draft.json));
      const posted = await run("ledger.saveJournal", draft.json.value);
      assert.equal(posted.json.ok, true, JSON.stringify(posted.json));
    };
    await post(first.json.value.paymentId, "CLEARED");
    assert.equal((await booksQuery("select pdc_status from vendor_payments where id=$1", [first.json.value.paymentId]))[0].pdc_status, "CLEARED");
    await post(second.json.value.paymentId, "BOUNCED");
    const reopened = (await booksQuery("select paid_amount, balance, status from purchases where id=$1", [second.json.value.id]))[0];
    assert.equal(Number(reopened.paid_amount), 0);
    assert.equal(Number(reopened.balance), 105);
    assert.notEqual(reopened.status, "PAID");
    assert.equal(Number((await booksQuery("select balance from suppliers where id='s1'"))[0].balance), 105);
    assert.equal(await trialBalanceIsZero(), true);
  });
});

test("automatic RV and PV skips require the company switch and advance both voucher entry paths", async () => {
  await withBooks(async () => {
    const docDate = "2026-10-24";
    const endpoint = "doc-numbers.skipNextVoucherNumber";
    const preview = async (kind, date = docDate) => {
      const response = await run("doc-numbers.previewNextNumber", { kind, docDate: date }, "user-admin", "GET");
      assert.equal(response.json.ok, true, JSON.stringify(response.json));
      return response.json.value.no;
    };
    const save = async (name, data) => {
      const response = await run(name, data);
      assert.equal(response.json.ok, true, JSON.stringify(response.json));
      return response.json.value;
    };
    await booksQuery("update settings set receipt_prefix='RV', vendor_payment_prefix='PV', next_receipt_no=8, next_vendor_payment_no=8, doc_number_widths=$1 where id='company'", [JSON.stringify({ receipt: 4, vendorPayment: 4 })]);
    const request = (kind, expectedNo, date = docDate) => ({ kind, docDate: date, expectedNo });

    assert.equal(await preview("vendorPayment"), "PV0008");
    const disabled = await run(endpoint, request("vendorPayment", "PV0008"));
    assert.equal(disabled.json.ok, false);
    assert.match(JSON.stringify(disabled.json), /Numbers & prefixes/);
    await save("masters.saveSettings", { allow_voucher_number_skip: true });
    const denied = await run(endpoint, request("vendorPayment", "PV0008"), "user-limited");
    assert.equal(denied.json.ok, false);
    assert.match(JSON.stringify(denied.json), /permission/i);

    const creditSale = await save("sales.saveInvoice", invoice({ paymentMethod: "CREDIT" }));
    const creditBill = await save("purchases.savePurchase", bill({ paymentMethod: "CREDIT" }));
    const cash = { paymentMethod: "CASH", cashAccount: "1002" };
    const rv = await save("sales.saveReceipt", { ...cash, customerId: "c1", invoiceId: creditSale.id, receiptDate: docDate, amount: 105 });
    const pv = await save("purchases.saveVendorPayment", { ...cash, supplierId: "s1", purchaseId: creditBill.id, paymentDate: docDate, amount: 105 });
    assert.equal(rv.receiptNo, "RV0008");
    assert.equal(pv.paymentNo, "PV0008");

    const postedBefore = await n("select count(*) as n from vouchers");
    const [first, retry] = await Promise.all([
      run(endpoint, request("vendorPayment", "PV0009")),
      run(endpoint, request("vendorPayment", "PV0009")),
    ]);
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    assert.equal(retry.json.ok, true, JSON.stringify(retry.json));
    assert.deepEqual([first.json.value.skipped, retry.json.value.skipped].sort(), ["", "PV0009"]);
    assert.equal(first.json.value.no, "PV0010");
    assert.equal(retry.json.value.no, "PV0010");
    assert.equal(await preview("vendorPayment"), "PV0010");
    assert.equal(await preview("receipt"), "RV0009");
    assert.deepEqual(await save(endpoint, request("receipt", "RV0009")), { no: "RV0010", warning: "", skipped: "RV0009" });
    assert.equal(await n("select count(*) as n from vouchers"), postedBefore);
    assert.equal(await n("select count(*) as n from receipts"), 1);
    assert.equal(await n("select count(*) as n from vendor_payments"), 1);
    const audit = await booksQuery("select entity_no, user_id from audit_logs where action='SKIP_VOUCHER_NUMBER' order by entity_no");
    assert.deepEqual(audit, [{ entity_no: "PV0009", user_id: "user-admin" }, { entity_no: "RV0009", user_id: "user-admin" }]);

    const paidSale = await save("sales.saveInvoice", invoice({ ...cash, settleNow: true }));
    const paidBill = await save("purchases.savePurchase", bill({ ...cash, supplierInvNo: "SUP-2", settleNow: true }));
    assert.equal(paidSale.receiptNo, "RV0010");
    assert.equal(paidBill.paymentNo, "PV0010");
    assert.equal(await trialBalanceIsZero(), true);
    await save("masters.saveSettings", { receipt_numbering: "manual" });
    const manual = await run(endpoint, request("receipt", "RV0011"));
    assert.equal(manual.json.ok, false);
    assert.match(JSON.stringify(manual.json), /requires automatic voucher numbering/);

    await booksQuery("update settings set vendor_payment_prefix='PV/{FY}/', numbering_mode='YEARLY', fy_start='2025-04-01' where id='company'");
    assert.equal(await preview("vendorPayment", "2026-03-31"), "PV/2025-26/0001");
    const yearly = await save(endpoint, request("vendorPayment", "PV/2025-26/0001", "2026-03-31"));
    assert.equal(yearly.no, "PV/2025-26/0002");
    assert.equal(await preview("vendorPayment", "2026-04-01"), "PV/2026-27/0001");
    await save("masters.saveSettings", { allow_voucher_number_skip: false });
    assert.equal(await preview("vendorPayment", "2026-03-31"), "PV/2025-26/0002");
  });
});
