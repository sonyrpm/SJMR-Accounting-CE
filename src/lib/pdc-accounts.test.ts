import assert from "node:assert/strict";
import test from "node:test";
import { choosePdcPostingCode, isPdcHoldingAccount, pdcHoldingSide } from "./pdc-accounts.ts";
import { moneyChoices, moneySelectMethod } from "./money-options.ts";

const books = [
  { code: "1001", name: "ADCB (UNB)", type: "ASSET", accountKind: "bank", reportGroup: "asset.current.cash", isActive: true },
  { code: "1002", name: "Cash Account-1", type: "ASSET", accountKind: "cash", reportGroup: "asset.current.cash", isActive: true },
  { code: "1005", name: "P.D.C Receivable", type: "ASSET", accountKind: "", reportGroup: "asset.current.receivable", isActive: true },
  { code: "1006", name: "WIO BANK", type: "ASSET", accountKind: "bank", reportGroup: "asset.current.cash", isActive: true },
  { code: "2000", name: "Accounts Receivable", type: "ASSET", accountKind: "", reportGroup: "asset.current.receivable", isActive: true },
  { code: "2010", name: "VAT (Receivable)", type: "ASSET", accountKind: "", reportGroup: "asset.current.tax", isActive: true },
  { code: "5000", name: "Accounts Payable", type: "LIABILITY", accountKind: "", reportGroup: "liability.current.payable", isActive: true },
  { code: "6003", name: "P.D.C Payable", type: "LIABILITY", accountKind: "", reportGroup: "liability.current.payable", isActive: true },
  { code: "6014", name: "VAT (PAYABLE)", type: "LIABILITY", accountKind: "", reportGroup: "liability.current.tax", isActive: true },
  { code: "1011", name: "PDC Receivable - WIO", type: "ASSET", accountKind: "", reportGroup: "asset.current.receivable", isActive: true },
  { code: "6016", name: "Cheque Payable - ADCB", type: "LIABILITY", accountKind: "", reportGroup: "liability.current.payable", isActive: true },
];

test("PDC holding accounts are the cheque accounts, not trade receivables or banks", () => {
  assert.equal(pdcHoldingSide(books[2]), "in");
  assert.equal(pdcHoldingSide(books[7]), "out");
  assert.equal(isPdcHoldingAccount(books[0]), false);
  assert.equal(isPdcHoldingAccount(books[4]), false);
  assert.equal(isPdcHoldingAccount(books[5]), false);
  assert.equal(isPdcHoldingAccount(books[6]), false);
  assert.equal(isPdcHoldingAccount(books[8]), false);
  assert.equal(pdcHoldingSide(books[9]), "in");
  assert.equal(pdcHoldingSide(books[10]), "out");
  assert.equal(isPdcHoldingAccount({ code: "1005", name: "Cheques in hand", type: "ASSET" }), true);
});

test("PDC cash list leads with holding accounts and still offers cash and bank", () => {
  assert.equal(moneySelectMethod("PDC"), "PDC");
  assert.equal(moneySelectMethod("CASH"), "CASH");
  assert.equal(moneySelectMethod("OTHER"), "BANK_TRANSFER");
  const pdc = moneyChoices(books, "PDC").map((row) => row.code);
  assert.deepEqual(pdc.slice(0, 4), ["1005", "1011", "6003", "6016"]);
  assert.ok(pdc.includes("1001"));
  assert.ok(pdc.includes("1002"));
  assert.equal(pdc.includes("2000"), false);
  assert.equal(pdc.includes("5000"), false);
  const cash = moneyChoices(books, "CASH").map((row) => row.code);
  assert.deepEqual(cash, ["1002"]);
  const bank = moneyChoices(books, "BANK_TRANSFER").map((row) => row.code);
  assert.deepEqual(bank, ["1001", "1006"]);
});

test("a PDC posts the selected holding account and does not post the bank", () => {
  assert.equal(choosePdcPostingCode("in", "1005", books), "1005");
  assert.equal(choosePdcPostingCode("in", "1011", books), "1011");
  assert.equal(choosePdcPostingCode("in", "1001", books), "1005");
  assert.equal(choosePdcPostingCode("in", "", books), "1005");
  assert.equal(choosePdcPostingCode("out", "6003", books), "6003");
  assert.equal(choosePdcPostingCode("out", "6016", books), "6016");
  assert.equal(choosePdcPostingCode("out", "1002", books), "6003");
  assert.throws(() => choosePdcPostingCode("in", "6003", books), /PDC receivable/);
  assert.throws(() => choosePdcPostingCode("out", "1005", books), /PDC payable/);
});
