import assert from "node:assert/strict";
import test from "node:test";
import { allocateLineVat, reconcileSavedLineVat } from "./vat-allocate.ts";

test("the 238.10 and 261.90 lines reconcile to VAT 25.00 (document rule; UAE is per line since Fix 408: 11.91 + 13.10 = 25.01)", () => {
  const lines = [
    { amount: 238.1, rate: 0.05 },
    { amount: 261.9, rate: 0.05 },
  ];
  const perLine = allocateLineVat({ lines, discount: 0, kind: "STANDARD", role: "sale", lineVat: true });
  assert.deepEqual([perLine.vatAmount, perLine.totalAmount, perLine.lines.map((l) => l.vatAmount)], [25.01, 525.01, [11.91, 13.1]]);
  const result = allocateLineVat({
    lines,
    discount: 0,
    kind: "STANDARD",
    role: "sale",
    lineVat: false,
  });
  assert.equal(result.subtotal, 500);
  assert.equal(result.vatAmount, 25);
  assert.equal(result.totalAmount, 525);
  assert.equal(result.lines[0].vatAmount, 11.91);
  assert.equal(result.lines[1].vatAmount, 13.09);
  assert.equal(result.lines[0].vatAmount + result.lines[1].vatAmount, 25);
});

test("a zero-rated line does not absorb the fils", () => {
  const result = allocateLineVat({
    lines: [
      { amount: 100, rate: 0.05 },
      { amount: 50, rate: 0 },
    ],
    discount: 0,
    kind: "STANDARD",
    role: "sale",
  });
  assert.equal(result.vatAmount, 5);
  assert.equal(result.lines[1].vatAmount, 0);
  assert.equal(result.lines[0].vatAmount, 5);
});

test("reverse-charge sales do not add VAT to the customer lines", () => {
  const result = allocateLineVat({
    lines: [{ amount: 200, rate: 0.05 }],
    discount: 0,
    kind: "REVERSE",
    role: "sale",
  });
  assert.equal(result.vatAmount, 0);
  assert.equal(result.totalAmount, 200);
  assert.equal(result.lines[0].vatAmount, 0);
});

test("many small lines share a multi-fils residual exactly once (document rule; per line each 0.005 rounds up to 0.01)", () => {
  const lines = Array.from({ length: 10 }, () => ({ amount: 0.1, rate: 0.05 }));
  assert.equal(allocateLineVat({ lines, discount: 0, kind: "STANDARD", role: "sale", lineVat: true }).vatAmount, 0.1);
  const result = allocateLineVat({ lines, discount: 0, kind: "STANDARD", role: "sale", lineVat: false });
  const sum = result.lines.reduce((total, line) => total + line.vatAmount, 0);
  assert.equal(result.vatAmount, 0.05);
  assert.equal(Math.round(sum * 100) / 100, 0.05);
});

test("printing a saved one-fils gap does not change the header", () => {
  const shown = reconcileSavedLineVat({
    lines: [
      { amount: 238.1, vatAmount: 11.91, rate: 0.05 },
      { amount: 261.9, vatAmount: 13.1, rate: 0.05 },
    ],
    discount: 0,
    headerVat: 25,
  });
  assert.equal(shown[0] + shown[1], 25);
});

test("a material VAT gap is not invented on the print", () => {
  const shown = reconcileSavedLineVat({
    lines: [{ amount: 100, vatAmount: 5, rate: 0.05 }],
    discount: 0,
    headerVat: 20,
    });
  assert.equal(shown[0], 5);
});
