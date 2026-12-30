// Fix 642: the tax report of a General company shares each document's taxable value and tax over its rates in whole minor units.
import assert from "node:assert/strict";
import test from "node:test";
import { buildGeneralTaxReport, type GenRegisterRow } from "./general-tax-report.ts";
import { checkGeneralTax } from "./tax/packs/gen/profile.ts";

const doc = (patch: Partial<GenRegisterRow>): GenRegisterRow => ({ kind: "invoice", id: "i1", date: "2026-11-05", no: "1", party: "A", taxNo: "", taxable: 0, tax: 0, total: 0, vatKind: "STANDARD", recoverable: true, ...patch });
const base = { taxName: "VAT", from: "2026-11-01", to: "2026-11-30", purchases: [], purchaseLines: [], parts: [] };

test("Fix 642: three lines with a document discount add up exactly by rate", () => {
  const r = buildGeneralTaxReport({ ...base, sales: [doc({ taxable: 2.99, tax: 0.48, total: 3.47 })], saleLines: [1, 2, 3].map(() => ({ docId: "i1", ratePct: 16, amount: 1, tax: 0.16 })) });
  assert.deepEqual(r.outputByRate, [{ ratePct: 16, taxable: 2.99, tax: 0.48, category: "standard" }]);
});

test("Fix 642: mixed rates keep the document's taxable value and tax", () => {
  const r = buildGeneralTaxReport({ ...base, sales: [doc({ taxable: 99.99, tax: 9.33, total: 109.32 })], saleLines: [{ docId: "i1", ratePct: 16, amount: 50, tax: 8 }, { docId: "i1", ratePct: 0, amount: 25, tax: 0 }, { docId: "i1", ratePct: 5, amount: 25, tax: 1.25 }] });
  const t = r.outputByRate.reduce((a, x) => a + Math.round(x.taxable * 100), 0) / 100;
  const v = r.outputByRate.reduce((a, x) => a + Math.round(x.tax * 100), 0) / 100;
  assert.equal(t, 99.99);
  assert.equal(v, 9.33);
});

test("Fix 642: reverse charge with input tax never recoverable is refused in the setup", () => {
  const r = checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "KE", defaultRatePct: 16, reverseCharge: true, inputRecovery: "no" });
  assert.equal(r.ok, false);
  const ok = checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "KE", defaultRatePct: 16, reverseCharge: true, inputRecovery: "bill" });
  assert.equal(ok.ok, true);
});
