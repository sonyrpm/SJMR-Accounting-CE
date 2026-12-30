import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chequeSettlementInput, chequeVoucherRequest, wantsChequeSettlement } from "./cheque-settlement.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("only a NEW document paid by cheque or PDC is turned into a document plus a voucher", () => {
  assert.equal(wantsChequeSettlement("CHEQUE", true), true);
  assert.equal(wantsChequeSettlement("pdc", true), true);
  assert.equal(wantsChequeSettlement("CHEQUE", false), false, "a saved document keeps its own way");
  for (const m of ["CREDIT", "CASH", "BANK_TRANSFER", "CARD", "", undefined, null]) assert.equal(wantsChequeSettlement(m, true), false);
});

test("the cheque details are checked with plain sentences before anything is saved", () => {
  const ok = chequeSettlementInput("sales", { chequeNo: " 123 ", chequeDate: "2026-12-01", cashAccount: "1005" });
  assert.deepEqual(ok, { chequeNo: "123", chequeDate: "2026-12-01", account: "1005", bankName: "", voucherNo: "" });
  assert.deepEqual(chequeSettlementInput("sales", { chequeDate: "2026-12-01", cashAccount: "1005" }), { error: "Enter Cheque Number and Cheque Date." });
  assert.deepEqual(chequeSettlementInput("sales", { chequeNo: "1", cashAccount: "1005" }), { error: "Enter Cheque Number and Cheque Date." });
  assert.deepEqual(chequeSettlementInput("sales", { chequeNo: "1", chequeDate: "01/12/2026", cashAccount: "1005" }), { error: "Enter a valid Cheque Date." });
  assert.deepEqual(chequeSettlementInput("sales", { chequeNo: "1", chequeDate: "2026-12-01" }), { error: "Choose the PDC account (P.D.C Receivable)." });
  assert.deepEqual(chequeSettlementInput("purchase", { chequeNo: "1", chequeDate: "2026-12-01" }), { error: "Choose the PDC account (P.D.C Payable)." });
  assert.equal((chequeSettlementInput("sales", { chequeNo: "1", chequeDate: "2026-12-01", cashAccount: "1005", receiptNo: "77" }) as { voucherNo: string }).voucherNo, "77");
  assert.equal((chequeSettlementInput("purchase", { chequeNo: "1", chequeDate: "2026-12-01", cashAccount: "6003", paymentNo: "88" }) as { voucherNo: string }).voucherNo, "88");
});

test("the voucher request is the whole document total, by PDC, linked to the document", () => {
  const cheque = { chequeNo: "9", chequeDate: "2026-12-01", account: "1005", bankName: "", voucherNo: "" };
  const sale = chequeVoucherRequest("sales", { partyId: "c1", documentId: "inv1", documentNo: "2026/1", date: "2026-10-24", total: 105, cheque });
  assert.deepEqual(sale, { amount: 105, discountAmount: 0, paymentMethod: "PDC", cashAccount: "1005", chequeNo: "9", chequeDate: "2026-12-01", bankName: undefined, notes: "", customerId: "c1", invoiceId: "inv1", receiptDate: "2026-10-24", description: "Invoice 2026/1", receiptNo: undefined });
  const buy = chequeVoucherRequest("purchase", { partyId: "s1", documentId: "p1", documentNo: "PUR/1", date: "2026-10-24", total: 105, cheque: { ...cheque, account: "6003", voucherNo: "5" } });
  assert.equal(buy.supplierId, "s1");
  assert.equal(buy.purchaseId, "p1");
  assert.equal(buy.paymentDate, "2026-10-24");
  assert.equal(buy.paymentNo, "5");
});

test("wiring: both saves make the voucher inside their own transaction, the screens show the fields and the Print cheque button", () => {
  const sales = read("src/lib/server/sales.ts");
  assert.match(sales, /wantsChequeSettlement\(data\.paymentMethod, !editId\)/);
  assert.match(sales, /insideSave\(\(\) => saveReceipt\(/);
  assert.match(sales, /voucherSale = chequeSale \|\| settleNow/);
  assert.match(sales, /voucherSale \? asPayMethod\("CREDIT"\)/);
  assert.match(sales, /insideSave\(\(\) => saveReceipt\([\s\S]{0,450}return \{ \.\.\.saved, receiptId: rec\.id, receiptNo: rec\.receiptNo/);
  const buys = read("src/lib/server/purchases.ts");
  assert.match(buys, /insideSave\(\(\) => saveVendorPayment\(/);
  assert.match(buys, /voucherBill = chequeBill \|\| settleNow/);
  assert.match(buys, /voucherBill \? asPayMethod\("CREDIT"\)/);
  assert.match(buys, /chequePayment,/, "getPurchase hands the cheque payment to the screen");
  const inv = read("src/components/invoice-form.tsx");
  for (const mark of ["data-cheque-no", "data-cheque-date", 'NextDocHint kind="receipt"', "Manual RV No", "!currentId || form.paymentMethod === \"CHEQUE\""]) assert.ok(inv.includes(mark), `invoice form lost ${mark}`);
  const bill = read("src/components/purchase-form.tsx");
  for (const mark of ["data-cheque-no", "data-cheque-date", 'NextDocHint kind="vendorPayment"', "Manual PV No", "data-print-cheque", "openChequePrint({ paymentId: chequePay.id })"]) assert.ok(bill.includes(mark), `purchase form lost ${mark}`);
  assert.match(read("src/routes/_authed/purchases/$id.tsx"), /chequePayment: d\.chequePayment/);
});
