// Fix 766 / 768: pure rules of the Simple receipt tick.
import assert from "node:assert/strict";
import test from "node:test";
import { savedSimpleReceipt, simpleReceiptApplies } from "@/lib/simple-receipt";

test("Fix 766: the tick applies only with a discount", () => {
  assert.equal(simpleReceiptApplies(100), true);
  assert.equal(simpleReceiptApplies(0), false);
  assert.equal(simpleReceiptApplies(-5), false);
  assert.equal(simpleReceiptApplies(Number.NaN), false);
});

test("Fix 766: the saved value keeps the earlier choice when a save sends none", () => {
  assert.equal(savedSimpleReceipt(true, false, 100), true);
  assert.equal(savedSimpleReceipt(false, true, 100), false);
  assert.equal(savedSimpleReceipt(undefined, true, 100), true);
  assert.equal(savedSimpleReceipt(undefined, false, 100), false);
  assert.equal(savedSimpleReceipt(true, true, 0), false, "no discount, never simple");
  assert.equal(savedSimpleReceipt("yes", false, 100), false, "only a real true counts");
});
