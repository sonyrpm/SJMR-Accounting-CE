import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { voucherFieldError } from "./voucher-checks.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("payment and receipt validation matches the server and runs before confirmation", () => {
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "", amount: 10, discount: 0, method: "CASH", cashAccount: "Cash", chequeNo: "", chequeDate: "",
  }), "Vendor is required");
  assert.equal(voucherFieldError({
    party: "customer", partyId: "", amount: 10, discount: 0, method: "CASH", cashAccount: "Cash", chequeNo: "", chequeDate: "",
  }), "Customer is required");
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "v1", amount: 0, discount: 0, method: "CASH", cashAccount: "Cash", chequeNo: "", chequeDate: "",
  }), "Amount must be greater than zero");
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "v1", amount: 0, discount: 5, method: "BANK_TRANSFER", cashAccount: "", chequeNo: "", chequeDate: "",
  }), "");
  assert.equal(voucherFieldError({
    party: "customer", partyId: "c1", amount: 5, discount: 0, method: "BANK_TRANSFER", cashAccount: "", chequeNo: "", chequeDate: "",
  }), "Choose a bank account.");
  assert.equal(voucherFieldError({
    party: "customer", partyId: "c1", amount: 5, discount: 0, method: "BANK_TRANSFER", cashAccount: "100781", chequeNo: "", chequeDate: "",
  }), "");
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "v1", amount: 5, discount: 0, method: "CASH", cashAccount: "", chequeNo: "", chequeDate: "",
  }), "Choose a cash account. Add cash accounts under Banking > Cash.");
  assert.equal(voucherFieldError({
    party: "customer", partyId: "c1", amount: 5, discount: 0, method: "PDC", cashAccount: "", chequeNo: "1", chequeDate: "2026-01-01",
  }), "Choose the PDC account (P.D.C Receivable).");
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "v1", amount: 5, discount: 0, method: "PDC", cashAccount: "P.D.C Payable", chequeNo: "", chequeDate: "",
  }), "Enter Cheque Number and Cheque Date.");
  assert.equal(voucherFieldError({
    party: "vendor", partyId: "v1", amount: 5, discount: 0, method: "CASH", cashAccount: "Cash", chequeNo: "", chequeDate: "",
    manual: true, manualNo: "", manualLabel: "Payment",
  }), "Payment number is required.");
  assert.equal(voucherFieldError({
    party: "customer", partyId: "c1", amount: 5, discount: 0, method: "CASH", cashAccount: "Cash", chequeNo: "", chequeDate: "",
    manual: true, manualNo: "Cash", manualLabel: "Receipt",
  }), "");

  for (const rel of [
    "src/routes/_authed/vendor-payments/new.tsx",
    "src/routes/_authed/vendor-payments/$id.tsx",
    "src/routes/_authed/receipts/new.tsx",
    "src/routes/_authed/receipts/$id.tsx",
  ]) {
    const source = read(rel);
    const check = source.indexOf("voucherFieldError(");
    const ask = source.indexOf("confirmTransactionSave(");
    const save = source.search(/saveVendorPayment\(|saveReceipt\(/);
    assert.ok(check > 0 && check < ask && ask < save, rel);
  }
  const payment = read("src/routes/_authed/vendor-payments/new.tsx");
  const receipt = read("src/routes/_authed/receipts/new.tsx");
  assert.match(payment, /savedId \? \(/);
  assert.match(receipt, /savedId \? \(/);
  assert.match(payment, /printKind="payment"/);
  assert.match(receipt, /printKind="receipt"/);
  assert.match(payment, /PartySearch/);
  assert.match(receipt, /PartySearch/);
  assert.doesNotMatch(payment, /<Select value=\{supplierId\}/);
  const po = read("src/components/purchase-form.tsx");
  assert.match(po, /Extra description/);
  assert.match(po, /kind === "po" \? "border-t border-border pt-2"/);
  assert.match(po, /sm:col-span-2/);
});
