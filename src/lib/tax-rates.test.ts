import assert from "node:assert/strict";
import test from "node:test";
import { formatVatPercent, historicalVatKind, taxDeleteMessage, validateTaxRate } from "./tax-rates.ts";

const seeded = [
  { id: "tax-vat5", name: "VAT@5%" },
  { id: "tax-exempt", name: "Exempt" },
  { id: "tax-zero", name: "VAT 0%" },
];

test("add, edit and reject a tax rate", () => {
  const added = validateTaxRate({ name: "VAT@15%", rate: "15", type: "Other" }, seeded);
  assert.equal(added.ok, true);
  if (added.ok) {
    assert.equal(added.value.name, "VAT@15%");
    assert.equal(added.value.rate, 15);
    assert.equal(added.value.type, "Other");
  }
  const edited = validateTaxRate({ name: "VAT@5%", rate: 5.5, type: "Percentage" }, seeded, "tax-vat5");
  assert.equal(edited.ok, true);
  if (edited.ok) assert.equal(edited.value.rate, 5.5);
  const duplicate = validateTaxRate({ name: "vat@5%", rate: 5, type: "Other" }, seeded);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.match(duplicate.reason, /already exists/i);
  const blank = validateTaxRate({ name: "  ", rate: 5, type: "Other" }, seeded);
  assert.equal(blank.ok, false);
  const over = validateTaxRate({ name: "High", rate: 100.001, type: "Other" }, seeded);
  assert.equal(over.ok, false);
  const cents = validateTaxRate({ name: "Half", rate: 2.555, type: "Other" }, seeded);
  assert.equal(cents.ok, false);
  const badType = validateTaxRate({ name: "GST", rate: 5, type: "GST" }, seeded);
  assert.equal(badType.ok, false);
  const zero = validateTaxRate({ name: "Nil", rate: 0, type: "" }, seeded);
  assert.equal(zero.ok, true);
  if (zero.ok) assert.equal(zero.value.type, "Other");
});

test("vat percent text, historical kinds and delete block", () => {
  assert.equal(formatVatPercent(5), "5%");
  assert.equal(formatVatPercent(0), "0%");
  assert.equal(formatVatPercent(15), "15%");
  assert.equal(formatVatPercent(7.5), "7.5%");
  assert.equal(formatVatPercent(null), "");
  assert.equal(historicalVatKind("tax-vat5"), "STANDARD");
  assert.equal(historicalVatKind("tax-exempt"), "EXEMPT");
  assert.equal(historicalVatKind("tax-zero"), "ZERO");
  assert.equal(historicalVatKind("tax-custom"), null);
  assert.equal(taxDeleteMessage(3), "This tax rate is used on 3 documents. Deactivate it instead of deleting.");
});
