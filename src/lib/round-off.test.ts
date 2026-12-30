import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateRoundOff,
  defaultRoundOffPolicy,
  invoiceRoundPosting,
  normalizeRoundOffPolicy,
  purchaseRoundPosting,
  resolveDocumentRoundOff,
  roundToIncrement,
  shareForReturn,
  validateRoundOffPolicy,
} from "./round-off.ts";

test("normal rounding matches the whole-dirham examples", () => {
  const low = roundToIncrement(120.25, "NORMAL", 1);
  assert.equal(low.amount, -0.25);
  assert.equal(low.final, 120);
  const high = roundToIncrement(120.75, "NORMAL", 1);
  assert.equal(high.amount, 0.25);
  assert.equal(high.final, 121);
  const mid = roundToIncrement(120.5, "NORMAL", 1);
  assert.equal(mid.final, 121);
  assert.equal(mid.amount, 0.5);
  assert.equal(roundToIncrement(120.25, "NORMAL", 0.25).amount, 0);
  assert.equal(roundToIncrement(120, "NORMAL", 1).amount, 0);
});

test("down and up move only in that direction", () => {
  assert.equal(roundToIncrement(120.25, "DOWN", 1).final, 120);
  assert.equal(roundToIncrement(120.25, "UP", 1).final, 121);
  assert.equal(roundToIncrement(120, "UP", 1).final, 120);
});

test("sales and purchase round-off journals balance without the 0.05 fallback", () => {
  const saleDown = invoiceRoundPosting(120.25, 5.73, -0.25);
  assert.equal(saleDown.taxable, 114.52);
  assert.equal(saleDown.party, 120);
  assert.equal(saleDown.roDebit, 0.25);
  assert.equal(saleDown.balanced, true);
  const saleUp = invoiceRoundPosting(120.75, 5.75, 0.25);
  assert.equal(saleUp.roCredit, 0.25);
  assert.equal(saleUp.party, 121);
  assert.equal(saleUp.balanced, true);
  const billDown = purchaseRoundPosting(114.52, 5.73, -0.25, "STANDARD");
  assert.equal(billDown.party, 120);
  assert.equal(billDown.roCredit, 0.25);
  assert.equal(billDown.balanced, true);
  const billUp = purchaseRoundPosting(114.52, 5.73, 0.75, "STANDARD");
  assert.equal(billUp.roDebit, 0.75);
  assert.equal(billUp.party, 121);
  assert.equal(billUp.balanced, true);
  const reverse = purchaseRoundPosting(114.52, 5.73, -0.25, "REVERSE");
  assert.equal(reverse.party, 114.27);
  assert.equal(reverse.balanced, true);
  assert.equal(invoiceRoundPosting(100, 5, 0).balanced, true);
});

test("returns allocate the original round-off once", () => {
  const half = shareForReturn(-0.25, 120, 60, 0, 0);
  assert.equal(half, -0.13);
  const rest = shareForReturn(-0.25, 120, 60, 60, half);
  assert.equal(rest, -0.12);
  assert.equal(allocateRoundOff({ originalR: -0.25, originalBase: 120, returnedBase: 120, alreadyAllocated: 0, finalSlice: true }), -0.25);
  assert.equal(shareForReturn(0, 120, 120, 0, 0), 0);
});

test("feature off and a saved document are not rewritten by a later setting", () => {
  const off = defaultRoundOffPolicy();
  assert.equal(off.master, false);
  assert.equal(validateRoundOffPolicy(off), "");
  const plain = resolveDocumentRoundOff({ policy: off, side: "sales", before: 120.25, request: { enabled: false } });
  assert.equal(plain.amount, 0);
  assert.equal(plain.final, 120.25);
  const on = normalizeRoundOffPolicy({ ...off, master: true });
  const rounded = resolveDocumentRoundOff({ policy: on, side: "sales", before: 120.25, request: { enabled: true, method: "NORMAL", increment: 1 } });
  assert.equal(rounded.amount, -0.25);
  assert.equal(rounded.final, 120);
  assert.throws(() => resolveDocumentRoundOff({
    policy: off,
    side: "sales",
    before: 120.25,
    request: { enabled: false },
    existing: { enabled: true, method: "NORMAL", increment: 1, amount: -0.25, before: 120.25, final: 120 },
  }));
  const kept = resolveDocumentRoundOff({
    policy: off,
    side: "sales",
    before: 120.25,
    request: { enabled: true, method: "NORMAL", increment: 1, amount: -0.25 },
    existing: { enabled: true, method: "NORMAL", increment: 1, amount: -0.25, before: 120.25, final: 120, appliedBy: "DOCUMENT_CHOICE" },
  });
  assert.equal(kept.final, 120);
  const open = normalizeRoundOffPolicy({ ...on, sales: { ...on.sales, allowMethodChange: true } });
  assert.throws(() => resolveDocumentRoundOff({
    policy: open,
    side: "sales",
    before: 10,
    request: { enabled: true, method: "MANUAL", amount: 1.5 },
  }));
  const ignored = resolveDocumentRoundOff({
    policy: on,
    side: "sales",
    before: 120.25,
    request: { enabled: true, method: "MANUAL", amount: 1.5 },
  });
  assert.equal(ignored.method, "NORMAL");
  assert.equal(ignored.final, 120);
});
