import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { documentVat, vatByRate } from "./tax-options.ts";
import { allocateLineVat, reconcileSavedLineVat } from "./vat-allocate.ts";
import { computeDocumentTax } from "./tax/engine.ts";
import { setLineVatChoice } from "./tax/meta.ts";
import { setActiveRegime } from "./tax/meta.ts";

// Fix 408: the UAE pack now works VAT out per line (FTA rule). Fix 403's per-rate rule stays for packs without per-line VAT,
// so these tests run with such a pack open (India); the last test shows the UAE pack's per-line figure.
before(() => setActiveRegime("IN"));
after(() => setActiveRegime("AE"));

const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

// Two 5% lines of 10.10 and a zero-rated line. Per line: 0.505 -> 0.51 twice = 1.02. Per rate on the sum: 20.20 x 5% = 1.01.
const MIXED = [
  { amount: 10.1, rate: 0.05 },
  { amount: 10.1, rate: 0.05 },
  { amount: 30, rate: 0 },
];

test("Fix 403: a mixed-rate document's VAT is per rate on the sum of that rate's lines, rounded half up", () => {
  const out = documentVat(MIXED, 0, "STANDARD", "sale");
  assert.equal(out.vatAmount, 1.01);
  assert.equal(out.subtotal, 50.2);
  assert.equal(out.totalAmount, 51.21);
  const groups = vatByRate(MIXED, 0);
  assert.deepEqual(groups.map((g) => [g.rate, g.taxable, g.vat]), [[0.05, 20.2, 1.01], [0, 30, 0]]);
});

test("Fix 403: the discount is shared over the rates and the shares add up to the discount", () => {
  const groups = vatByRate(MIXED, 10);
  assert.equal(sum(groups.map((g) => g.taxable)), 40.2);
  // 5% share = 10 x 20.2 / 50.2 = 4.02; 16.18 x 5% = 0.809 -> 0.81
  assert.deepEqual(groups.map((g) => g.taxable), [16.18, 24.02]);
  assert.equal(documentVat(MIXED, 10, "STANDARD", "sale").vatAmount, 0.81);
});

test("Fix 403: line VAT of each rate adds up to that rate's VAT (largest remainder) and to the header", () => {
  const alloc = allocateLineVat({ lines: MIXED, discount: 0, kind: "STANDARD", role: "sale" });
  assert.equal(alloc.vatAmount, 1.01);
  assert.deepEqual(alloc.lines.map((l) => l.vatAmount), [0.51, 0.5, 0]);
  const three = [{ amount: 3.33, rate: 0.05 }, { amount: 3.33, rate: 0.05 }, { amount: 3.33, rate: 0.05 }, { amount: 7.77, rate: 0.15 }];
  const a3 = allocateLineVat({ lines: three, discount: 0, kind: "STANDARD", role: "purchase" });
  // 9.99 x 5% = 0.4995 -> 0.50 ; 7.77 x 15% = 1.1655 -> 1.17
  assert.equal(a3.vatAmount, 1.67);
  assert.equal(sum(a3.lines.slice(0, 3).map((l) => l.vatAmount)), 0.5);
  assert.equal(a3.lines[3].vatAmount, 1.17);
});

test("Fix 403: one-rate documents are unchanged (same document total rule as before)", () => {
  const one = [{ amount: 10.1, rate: 0.05 }, { amount: 10.1, rate: 0.05 }];
  assert.equal(documentVat(one, 0, "STANDARD", "sale").vatAmount, 1.01);
  assert.equal(documentVat([{ amount: 838.1, rate: 0.05 }], 0, "STANDARD", "sale").vatAmount, 41.91);
});

test("Fix 403: reverse charge on a sale adds no VAT; a purchase under reverse charge keeps the grouped VAT off the payable", () => {
  assert.equal(documentVat(MIXED, 0, "REVERSE", "sale").vatAmount, 0);
  const rc = documentVat(MIXED, 0, "REVERSE", "purchase");
  assert.equal(rc.vatAmount, 1.01);
  assert.equal(rc.totalAmount, 50.2);
});

test("Fix 403: a saved header that differs (old per-line figure) is kept as stored, lines still add up to it", () => {
  const alloc = allocateLineVat({ lines: MIXED, discount: 0, kind: "STANDARD", role: "sale", headerVat: 1.02 });
  assert.equal(alloc.vatAmount, 1.02);
  assert.equal(sum(alloc.lines.map((l) => l.vatAmount)), 1.02);
  // printing an old document keeps its stored line VAT
  const kept = reconcileSavedLineVat({ lines: MIXED.map((l) => ({ amount: l.amount, rate: l.rate, vatAmount: l.rate ? 0.51 : 0 })), discount: 0, headerVat: 1.02 });
  assert.deepEqual(kept, [0.51, 0.51, 0]);
});

test("Fix 403 / Fix 408 / Fix 481: the UAE tax pack defaults to Off (per rate = 1.01) and gives the per-line figure (1.02) when explicitly On", () => {
  const def = computeDocumentTax({ regime: "AE", docType: "invoice", role: "sale", date: "2026-11-21", kind: "STANDARD", discount: 0,
    lines: MIXED.map((l) => ({ amount: l.amount, ratePct: l.rate * 100 })) });
  assert.equal(def.taxTotal, 1.01);
  assert.equal(def.total, 51.21);
  assert.deepEqual(def.lines.map((l) => l.taxes[0].amount), [0.51, 0.5, 0]);
  try {
    setLineVatChoice(true);
    const r = computeDocumentTax({ regime: "AE", docType: "invoice", role: "sale", date: "2026-11-21", kind: "STANDARD", discount: 0,
      lines: MIXED.map((l) => ({ amount: l.amount, ratePct: l.rate * 100 })) });
    assert.equal(r.taxTotal, 1.02);
    assert.equal(r.total, 51.22);
    assert.deepEqual(r.lines.map((l) => l.taxes[0].amount), [0.51, 0.51, 0]);
  } finally {
    setLineVatChoice(null);
  }
});
