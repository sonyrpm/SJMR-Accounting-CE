// Fix 674: a bank-transfer receipt / vendor payment needs a bank account (listed on the screen), posts to it, and the COH Excel list treats it like cash (Cash & Bank, not PDC).
// Real books server, real bundle.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { hashPassword } from "../src/lib/password.ts";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix674-bundle-"));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix674-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ deliveryNotes: { view: true, add: false, edit: false, delete: false }, invoices: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}





async function seed() {
  const auth = await import("../src/lib/ensure-auth.ts");
  await auth.seedCoa(booksSql());
  await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
  await auth.applyNewCompanyDefaults(booksSql());
  await booksQuery("alter table settings add column if not exists coh_enabled boolean");
  await booksQuery("update settings set coh_xlsx_path = $1, coh_enabled = true where id = 'company'", [path.join(os.tmpdir(), "x.xlsx")]);
  await booksQuery("insert into customers (id, customer_code, name) values ('c1','CA001','Al Noor Trading')");
  await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1','SV001','Delta Supplies')");
  await booksQuery("insert into accounts(id,code,name,type,account_kind) values('bk1','100781','ADCB Current','ASSET','bank') on conflict do nothing");
}

test("Fix 674: bank transfer needs a bank account and posts to it", async () => {
  await withBooks(async () => {
    await seed();
    const base = { customerId: "c1", amount: 100, discountAmount: 0, receiptDate: "2026-12-01", paymentMethod: "BANK_TRANSFER", allocations: [], advanceAck: 100 };
    const none = await run("sales.saveReceipt", { ...base, cashAccount: "" });
    assert.equal(none.json.ok, false);
    assert.match(JSON.stringify(none.json), /Choose a bank account/);
    const ok = await run("sales.saveReceipt", { ...base, cashAccount: "100781", bankName: "ADCB Current" });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    const row = (await booksQuery("select cash_account, bank_name, payment_method from receipts"))[0];
    assert.equal(row.cash_account, "100781");
    assert.equal(row.bank_name, "ADCB Current");
    const lines = await booksQuery("select l.account_code, l.debit from voucher_lines l join vouchers v on v.id = l.voucher_id where v.source_type = 'Receipt' and l.debit > 0");
    assert.equal(lines[0].account_code, "100781", "the bank account is debited");
    // Community Edition: COH Excel is not part of this edition, so its pending list is not a books action here.
    const pending = await run("coh-export.listCohPending", { kind: "receipt", from: "", to: "" }, "user-admin", "GET");
    assert.equal(pending.json.ok, false);
    const { isPdcCashAccount } = await import("../src/lib/cheque-desc.ts");
    assert.equal(isPdcCashAccount(row.cash_account), false, "a bank account is not the PDC list");
    const pnone = await run("purchases.saveVendorPayment", { supplierId: "s1", amount: 50, discountAmount: 0, paymentDate: "2026-12-01", paymentMethod: "BANK_TRANSFER", cashAccount: "", allocations: [] });
    assert.equal(pnone.json.ok, false);
    assert.match(JSON.stringify(pnone.json), /Choose a bank account/);
  });
});

test("voucher design applies default descriptions on posting and retains the original balances", async () => {
  await withBooks(async () => {
    await seed();
    const design = { enabled: true, useDefaultDescription: true, defaultDescription: "{voucher_no} for {party_name}" };
    const saved = await run("masters.saveSettings", {
      invoice_doc_layouts: JSON.stringify({ on: false, vouchers: { receipt: design, payment: design } }),
    });
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    const opts = { amount: 50, discountAmount: 0, paymentMethod: "BANK_TRANSFER", cashAccount: "100781", allocations: [], advanceAck: 50 };
    const receipt = await run("sales.saveReceipt", { ...opts, customerId: "c1", receiptDate: "2026-12-01" });
    const payment = await run("purchases.saveVendorPayment", { ...opts, supplierId: "s1", paymentDate: "2026-12-01" });
    assert.equal(receipt.json.ok, true, JSON.stringify(receipt.json));
    assert.equal(payment.json.ok, true, JSON.stringify(payment.json));
    await booksQuery("update customers set balance = 400 where id = 'c1'");
    await booksQuery("update suppliers set balance = 200 where id = 's1'");
    const [rv] = await booksQuery("select receipt_no, description, print_balances from receipts");
    const [pv] = await booksQuery("select payment_no, description, print_balances from vendor_payments");
    assert.equal(rv.description, `${rv.receipt_no} for Al Noor Trading`);
    assert.equal(pv.description, `${pv.payment_no} for Delta Supplies`);
    for (const row of [rv, pv]) {
      const balance = typeof row.print_balances === "string" ? JSON.parse(row.print_balances) : row.print_balances;
      assert.equal(balance.partyBefore, 0);
      assert.equal(balance.party, -50);
    }
  });
});

test("Fix 674: the screens list banks for a bank transfer", () => {
  const rec = fs.readFileSync(path.join(repo, "src/routes/_authed/receipts/new.tsx"), "utf8");
  assert.match(rec, /method === "BANK_TRANSFER" \|\| isChequeMethod\(method\)/);
  assert.doesNotMatch(rec, /<Field label="Bank"><Input/);
  const vp = fs.readFileSync(path.join(repo, "src/routes/_authed/vendor-payments/new.tsx"), "utf8");
  assert.match(vp, /Bank account/);
});

test("settings conflicts preserve newer changes and keep independently edited voucher designs", async () => {
  await withBooks(async () => {
    const save = (data, user = "user-admin") => run("masters.saveSettings", data, user);
    const read = async () => (await booksQuery("select website, invoice_doc_layouts, purchase_edit_lock, place_of_supply from settings where id='company'"))[0];
    assert.equal((await save({ website: "https://before.example" })).json.ok, true);
    assert.equal((await save({ website: "" })).json.ok, true);
    const stale = await save({ website: "https://stale.example", _base: { website: "https://before.example" } });
    assert.equal(stale.json.ok, false);
    assert.match(stale.json.error, /another window/);
    assert.equal((await read()).website, "");
    const baseline = (await read()).invoice_doc_layouts;
    const layouts = (minimalVouchers) => ({
      invoice_doc_layouts: JSON.stringify({ on: false, map: {}, minimalVouchers }),
      _base: { invoice_doc_layouts: baseline },
    });
    assert.equal((await save(layouts({ receipt: true }))).json.ok, true);
    assert.equal((await save(layouts({ payment: true }))).json.ok, true);
    assert.deepEqual(JSON.parse((await read()).invoice_doc_layouts).minimalVouchers, { receipt: true, payment: true });
    const docBase = (await read()).invoice_doc_layouts;
    const designSave = (design) => save({
      invoice_doc_layouts: JSON.stringify({ ...JSON.parse(docBase), vouchers: { receipt: design } }),
      _base: { invoice_doc_layouts: docBase },
    });
    assert.equal((await designSave({ enabled: true, footer: "First" })).json.ok, true);
    const sameVoucher = await designSave({ enabled: true, footer: "Second" });
    assert.equal(sameVoucher.json.ok, false);
    assert.match(sameVoucher.json.error, /Receipt Voucher.*changed in another window/);

    const perms = JSON.stringify({ settings: { view: true, edit: false }, taxSettings: { view: true, edit: true } });
    await booksQuery("update staff_users set permissions=$1 where user_id='user-limited'", [perms]);
    assert.equal((await save({ place_of_supply: true }, "user-limited")).json.ok, true);
    assert.equal((await read()).place_of_supply, true);
    assert.equal((await save({ website: "https://forbidden.example" }, "user-limited")).json.ok, false);
    assert.equal((await read()).website, "");

    assert.equal((await save({ purchase_edit_lock: false })).json.ok, true);
    const preview = await run("settings-reset.settingsResetPreview", { section: "sales" }, "user-admin", "GET");
    assert.equal(preview.json.ok, true, JSON.stringify(preview.json));
    assert.equal(preview.json.value.baseline.purchase_edit_lock, false);
  });
});

test("default RV and PV descriptions use posted allocations, preserve custom text and omit small balances", async () => {
  await withBooks(async () => {
    await seed();
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    const save = async (name, data) => {
      const result = await run(name, data);
      assert.equal(result.json.ok, true, JSON.stringify(result.json));
      return result.json.value;
    };
    await save("masters.saveSettings", {
      invoice_doc_layouts: JSON.stringify({ on: false, vouchers: {
        receipt: { useDefaultDescription: true, descriptionArabic: true }, payment: { useDefaultDescription: true },
      } }),
    });
    const items = [{ description: "Services", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 }];
    const invoice = await save("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-12-01", items, paymentMethod: "CREDIT" });
    const bill = await save("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "SUP-7", purchaseDate: "2026-12-01", items, paymentMethod: "CREDIT", chargeType: "EXPENSE" });
    const rvData = { customerId: "c1", receiptDate: "2026-12-02", paymentMethod: "BANK_TRANSFER", cashAccount: "100781" };
    const rv = await save("sales.saveReceipt", { ...rvData, amount: 50, allocations: [{ id: invoice.id, amount: 50 }] });
    assert.ok(rv.description.includes(`against invoice ${invoice.invoiceNo}`));
    assert.match(rv.description, /Remaining invoice balance/);
    assert.match(rv.description, /Customer balance due: AED 55[.]00/);
    assert.match(rv.description, /تم استلام دفعة من/);
    await save("sales.saveReceipt", { ...rvData, amount: 55, allocations: [{ id: invoice.id, amount: 55 }], description: "Entered by hand" });
    assert.equal((await booksQuery("select description from receipts where id=$1", [rv.id]))[0].description, rv.description);
    assert.equal((await booksQuery("select count(*)::int n from receipts where description='Entered by hand'"))[0].n, 1);
    const pv = await save("purchases.saveVendorPayment", {
      supplierId: "s1", paymentDate: "2026-12-02", paymentMethod: "BANK_TRANSFER", cashAccount: "100781", amount: 104.50,
      allocations: [{ id: bill.id, amount: 104.50 }],
    });
    assert.equal(pv.description, "Payment made to Delta Supplies against supplier invoice SUP-7.");
    assert.equal((await booksQuery("select description from vendor_payments where id=$1", [pv.id]))[0].description, pv.description);

    const paidNow = { items, settleNow: true, paymentMethod: "BANK_TRANSFER", cashAccount: "100781" };
    const paidInvoice = await save("sales.saveInvoice", { ...paidNow, customerId: "c1", invoiceDate: "2026-12-03" });
    const paidBill = await save("purchases.savePurchase", { ...paidNow, supplierId: "s1", supplierInvNo: "SUP-8", purchaseDate: "2026-12-03", chargeType: "EXPENSE" });
    const [paidReceipt] = await booksQuery("select description from receipts where id=$1", [paidInvoice.receiptId]);
    const [paidPayment] = await booksQuery("select description from vendor_payments where id=$1", [paidBill.paymentId]);
    assert.ok(paidReceipt.description.includes(`against invoice ${paidInvoice.invoiceNo}`));
    assert.match(paidReceipt.description, /تم استلام دفعة من/);
    assert.equal(paidPayment.description, "Payment made to Delta Supplies against supplier invoice SUP-8.");
    // A tax-inclusive expense remains in the sheet, with tax and payment posted only through Purchases.
    await booksQuery("insert into accounts(id,code,name,type,account_kind) values('pc792','91792','Petty cash','ASSET','cash'),('ex792','92792','Petrol','EXPENSE','')");
    await save("petty-cash.savePettyAccount",{code:"91792"});
    const person=await save("petty-cash.savePettyPerson",{name:"Petty bills"});
    const expense=await save("petty-cash.savePettyEntry",{personId:person.id,date:"2026-12-04",kind:"PAID",amount:105,lines:[{code:"92792",amount:105}],createBill:true,purchaseBill:true});
    const request={items,settleNow:true,paymentMethod:"CASH",cashAccount:"91792",supplierId:"s1",supplierInvNo:"PC-792",purchaseDate:"2026-12-04",chargeType:"EXPENSE",pettyEntryId:expense.id};
    const linked=await save("purchases.savePurchase",request);
    const [entry]=await booksQuery("select * from petty_cash_entries where id=$1",[expense.id]);
    // Fix 800: the bill and its payment say who gave the bill, when the expense was recorded and when it was paid
    const [billNote]=await booksQuery("select notes from purchases where id=$1",[linked.id]);
    const [payNote]=await booksQuery("select notes from vendor_payments where id=$1",[linked.paymentId]);
    assert.match(billNote.notes,/^Petty cash · Bill given by Petty bills · Expense recorded 04\/12\/2026( \d{2}:\d{2})? · Paid \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    assert.equal(payNote.notes,billNote.notes);
    assert.equal(entry.purchase_id,linked.id);
    assert.equal(entry.payment_id,linked.paymentId);
    assert.equal(entry.purchase_bill,true);
    const [tax]=await booksQuery("select vat_amount,balance from purchases where id=$1",[linked.id]);
    assert.equal(Number(tax.vat_amount),5);
    assert.equal(Number(tax.balance),0);
    assert.equal((await run("purchases.savePurchase",{...request,supplierInvNo:"PC-duplicate"})).json.ok,false);
    const stale=await run("ledger.saveJournal",{date:"2026-12-31",refNo:"PETTY-2026-12",narration:"Monthly expenses",lines:[
      {code:"92792",debit:105,credit:0},{code:"91792",debit:0,credit:105},
    ]});
    assert.match(JSON.stringify(stale.json),/petty cash review/);
    const [net]=await booksQuery("select sum(credit-debit) as spent from voucher_lines where account_code='91792'");
    assert.equal(Number(net.spent),105);
    await save("petty-cash.pettyControl",{action:"options",personId:person.id,month:"2026-12",options:{link:true}});
    const paid=await save("purchases.savePurchase",{...request,pettyEntryId:undefined,supplierInvNo:"PC-794"});
    const lookup=await run("petty-cash.pettyLookup",{mode:"bills",amount:105,month:"2026-12",personId:person.id},"user-admin","GET");
    assert.equal(lookup.json.value?.bills?.[0]?.id,paid.id,JSON.stringify(lookup.json));
    const attach={personId:person.id,date:"2026-12-04",kind:"PAID",amount:105,lines:[{code:"92792",amount:105}],linkId:paid.id,purchaseBill:true};
    await save("petty-cash.savePettyEntry",attach);
    assert.equal((await run("petty-cash.savePettyEntry",attach)).json.ok,false);
    assert.equal(Number((await booksQuery("select sum(credit-debit) as spent from voucher_lines where account_code='91792'"))[0].spent),210);
    const pettyOptions = {action:"options",personId:person.id,month:"2026-12",options:{quickBills:true,billSeries:true,cashReport:true,billExpenseAccount:"92792"}};
    const nonExpense = await run("petty-cash.pettyControl",{...pettyOptions,options:{...pettyOptions.options,billExpenseAccount:"91792"}});
    assert.equal(nonExpense.json.ok,false);
    assert.match(nonExpense.json.error,/active expense account/);
    await save("petty-cash.pettyControl",pettyOptions);
    const overview = await run("petty-cash.getPettyCash",{},"user-admin","GET");
    assert.equal(overview.json.value.features.billExpenseAccount,"92792");
    await booksQuery("update settings set round_off_policy=$1 where id='company'",[JSON.stringify({master:true})]);
    const before=(await booksQuery("select balance from suppliers where id='s1'"))[0].balance;
    const quick={...request,pettyEntryId:undefined,supplierInvNo:"PC-796",items:[{description:"Fuel",quantity:1,unitPrice:99.05,amount:99.05,vatAmount:4.95}],
      quickPetty:{code:"92792",personId:person.id,paid:103.75,tax:4.95,net:99.05},roundOff:{enabled:true,method:"MANUAL",amount:-0.25}};
    const bad=await run("purchases.savePurchase",{...quick,cashAccount:"100781"});
    assert.equal(bad.json.ok,false);
    assert.equal((await booksQuery("select id from petty_cash_entries where description='Fuel'")).length,0);
    const result=await save("purchases.savePurchase",quick);
    assert.equal(result.paymentNo,"PCPV-0001");
    assert.match((await booksQuery("select notes from purchases where id=$1",[result.id]))[0].notes,/Bill given by Petty bills/);
    assert.match((await booksQuery("select notes from vendor_payments where id=$1",[result.paymentId]))[0].notes,/Bill given by Petty bills/);
    assert.equal((await run("purchases.savePurchase",quick)).json.ok,false);
    assert.equal(Number((await booksQuery("select balance from suppliers where id='s1'"))[0].balance),Number(before));
    assert.equal(Number((await booksQuery("select sum(credit-debit) as spent from voucher_lines where account_code='91792'"))[0].spent),313.75);
    assert.equal(Number((await booksQuery("select sum(debit-credit) as net from voucher_lines where account_code='92792'"))[0].net),99.05);
    const plus=await save("purchases.savePurchase",{...quick,supplierInvNo:"PC-797",quickPetty:{...quick.quickPetty,paid:104.25},roundOff:{...quick.roundOff,amount:0.25}});
    assert.equal(plus.paymentNo,"PCPV-0002");
    const report=await run("petty-cash.pettyLookup",{mode:"cashReport",month:"2026-12",personId:person.id},"user-admin","GET");
    const bills=report.json.value?.cashBills;
    assert.equal(bills?.length,4,JSON.stringify(report.json));
    assert.deepEqual(bills.slice(-2).map(b=>[b.number,b.taxable,b.tax,b.total]),[["PC-796",99.05,4.95,104],["PC-797",99.05,4.95,104]]);
    assert.equal((await run("petty-cash.previewPettyPost",{month:"2026-12"},"user-admin","GET")).json.value?.total,0);
    const expectedLists = {
      all:["SUP-7","SUP-8","PC-792","PC-794","PC-796","PC-797"],
      "petty-cash":["PC-792","PC-794","PC-796","PC-797"],
      normal:["SUP-7","SUP-8"],
    };
    for (const [billType, expected] of Object.entries(expectedLists)) {
      for (const page of [undefined,1]) {
        const register = await run("ledger.purchaseReport",{from:"2026-12-01",to:"2026-12-31",billType,page},"user-admin","GET");
        assert.equal(register.json.ok,true,JSON.stringify(register.json));
        const list = register.json.value;
        assert.equal(list.billType,billType);
        assert.deepEqual(list.bills.map(b=>b.no).sort(),[...expected].sort());
        assert.equal(list.totals.count,expected.length);
        assert.equal(list.totals.purchases,billType==="all"?628:billType==="petty-cash"?418:210);
      }
    }
    // Fix 802: the bill of a petty cash expense is deleted together with its payment, with the Hi-Sec PIN, and the expense goes back to the monthly journal
    const [plusEntry]=await booksQuery("select id,payment_id from petty_cash_entries where purchase_id=$1",[plus.id]);
    assert.ok(plusEntry.payment_id);
    const pettyNet=async()=>Number((await booksQuery("select sum(credit-debit) as spent from voucher_lines where account_code='91792'"))[0].spent);
    const netBefore=await pettyNet();
    await booksQuery("update settings set hi_sec_pin=$1 where id='company'",[await hashPassword("2468")]);
    const purchaseTaxRows = id => booksQuery("select id from document_tax where doc_type='purchase' and doc_id=$1", [id]);
    assert.ok((await purchaseTaxRows(plus.id)).length > 0);
    assert.equal((await run("purchases.deletePettyBill",{entryId:plusEntry.id,hiSecPin:"0000"})).json.ok,false,"a wrong PIN deletes nothing");
    assert.equal((await booksQuery("select id from purchases where id=$1",[plus.id])).length,1);
    assert.equal((await run("purchases.deletePettyBill",{entryId:"missing",hiSecPin:"2468"})).json.ok,false);
    await save("purchases.deletePettyBill",{entryId:plusEntry.id,hiSecPin:"2468"});
    assert.equal((await booksQuery("select id from purchases where id=$1",[plus.id])).length,0,"the bill is gone");
    assert.equal((await purchaseTaxRows(plus.id)).length, 0);
    assert.equal((await booksQuery("select id from vendor_payments where id=$1",[plusEntry.payment_id])).length,0,"its payment is gone");
    const [back]=await booksQuery("select purchase_id,payment_id,purchase_bill,bill_pending from petty_cash_entries where id=$1",[plusEntry.id]);
    assert.equal(back.purchase_id,null);assert.equal(back.payment_id,null);assert.equal(back.purchase_bill,false);assert.equal(back.bill_pending,true,"the expense is back in the monthly journal");
    assert.equal(Math.round((netBefore-await pettyNet())*100)/100,104.25,"the petty cash payment was reversed");
    assert.equal((await run("purchases.deletePettyBill",{entryId:plusEntry.id,hiSecPin:"2468"})).json.ok,false,"an expense without a bill cannot be deleted again");

    const standalone = await save("purchases.savePurchase", {
      supplierId: "s1", supplierInvNo: "SUP-TAX-DELETE", purchaseDate: "2026-12-04",
      items, paymentMethod: "CREDIT", chargeType: "EXPENSE",
    });
    assert.ok((await purchaseTaxRows(standalone.id)).length > 0);
    await save("purchases.deletePurchase", { id: standalone.id, hiSecPin: "2468" });
    assert.equal((await purchaseTaxRows(standalone.id)).length, 0);
    assert.ok((await purchaseTaxRows(bill.id)).length > 0, "other purchase tax rows stay intact");
  });
});
