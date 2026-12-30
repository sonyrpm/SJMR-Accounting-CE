import assert from "node:assert/strict";
import test from "node:test";
import { docTotals, money } from "./money.ts";
import {
  documentRatePercent,
  documentVat,
  inclusiveVatPortion,
  kindForRate,
  legacyTaxRateId,
  vatOptionLabel,
} from "./tax-options.ts";

test("tax option labels and kinds", () => {
  assert.equal(vatOptionLabel("VAT@5%", 5), "VAT@5% (5%)");
  assert.equal(vatOptionLabel("Exempt", 0), "Exempt (0%)");
  assert.equal(kindForRate("Exempt", 0), "EXEMPT");
  assert.equal(kindForRate("VAT 0%", 0), "ZERO");
  assert.equal(kindForRate("VAT@5%", 5), "STANDARD");
  assert.equal(legacyTaxRateId("STANDARD"), "tax-vat5");
  assert.equal(legacyTaxRateId("EXEMPT"), "tax-exempt");
  assert.equal(legacyTaxRateId("ZERO"), "tax-zero");
  assert.equal(legacyTaxRateId("REVERSE"), null);
});

test("one rate matches the existing document total", () => {
  const lines = [{ amount: 100, rate: 0.05 }, { amount: 40, rate: 0.05 }];
  const next = documentVat(lines, 10, "STANDARD", "sale");
  const old = docTotals(lines, 10, "STANDARD", "sale", 0.05);
  assert.deepEqual(next, old);
  assert.equal(next.vatAmount, money(130 * 0.05));
});

test("mixed lines keep their own rate", () => {
  const next = documentVat(
    [{ amount: 100, rate: 0.05 }, { amount: 100, rate: 0 }],
    0,
    "STANDARD",
    "sale",
  );
  assert.equal(next.subtotal, 200);
  assert.equal(next.vatAmount, 5);
  assert.equal(next.totalAmount, 205);
});

test("inclusive 5% split stays on 5/105", () => {
  assert.equal(inclusiveVatPortion(105, 5), money((105 * 5) / 105));
  assert.equal(inclusiveVatPortion(105, 0), 0);
  assert.equal(documentRatePercent("STANDARD", null), 5);
  assert.equal(documentRatePercent("ZERO", null), 0);
  assert.equal(documentRatePercent("STANDARD", 15), 15);
});
