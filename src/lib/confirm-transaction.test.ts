import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { transactionSaveMessage } from "./confirm-transaction.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("transaction save asks with the document name and does not invent a second question", () => {
  assert.equal(transactionSaveMessage(), "Do you want to save this transaction?");
  assert.equal(transactionSaveMessage(" receipt "), "Do you want to save this receipt?");
  assert.equal(transactionSaveMessage("purchase bill"), "Do you want to save this purchase bill?");
});

test("transaction saves confirm once and invoice keeps its own question", () => {
  const invoice = read("src/components/invoice-form.tsx");
  assert.match(invoice, /Do you want to save this invoice\?/);
  assert.doesNotMatch(invoice, /confirmTransactionSave/);
  const confirmed = [
    "src/components/purchase-form.tsx",
    "src/routes/_authed/receipts/new.tsx",
    "src/routes/_authed/receipts/$id.tsx",
    "src/routes/_authed/vendor-payments/new.tsx",
    "src/routes/_authed/vendor-payments/$id.tsx",
    "src/routes/_authed/journals.tsx",
    "src/routes/_authed/credit-notes/new.tsx",
    "src/routes/_authed/credit-notes/$id.tsx",
    "src/routes/_authed/debit-notes/index.tsx",
    "src/routes/_authed/debit-notes/$id.tsx",
    "src/routes/_authed/advances/index.tsx",
    "src/routes/_authed/timesheets/index.tsx",
    "src/routes/_authed/payroll/$id.tsx",
    "src/routes/_authed/employee-payments/index.tsx",
    "src/routes/_authed/pos.tsx",
  ];
  for (const rel of confirmed) {
    const source = read(rel);
    assert.match(source, /confirmTransactionSave\(/, rel);
    const saveAt = source.indexOf("confirmTransactionSave(");
    assert.ok(saveAt > 0, rel);
  }
  assert.doesNotMatch(read("src/routes/_authed/settings.tsx"), /confirmTransactionSave/);
  assert.doesNotMatch(read("src/routes/_authed/customers.tsx"), /confirmTransactionSave/);
  const purchase = read("src/components/purchase-form.tsx");
  assert.ok(purchase.indexOf("if (!force)") < purchase.indexOf("confirmTransactionSave("));
  assert.ok(purchase.indexOf("confirmTransactionSave(") < purchase.indexOf("savePurchase("));
  const receipt = read("src/routes/_authed/receipts/new.tsx");
  assert.ok(receipt.indexOf("voucherFieldError(") < receipt.indexOf("confirmTransactionSave("));
  assert.ok(receipt.indexOf("allocationCapMessage(") < receipt.indexOf("confirmTransactionSave("));
  assert.ok(receipt.indexOf("confirmTransactionSave(") < receipt.indexOf("saveReceipt("));
  const pos = read("src/routes/_authed/pos.tsx");
  const commit = pos.slice(pos.indexOf("async function commit"));
  assert.ok(commit.indexOf("confirmTransactionSave(") < commit.indexOf("savePosSale("));
  assert.ok(commit.indexOf("savePosSale(") < commit.indexOf("openPrintPreview("));
});
