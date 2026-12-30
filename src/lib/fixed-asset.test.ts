import assert from "node:assert/strict";
import test from "node:test";
import {
  accumulatedDepreciation,
  assertDepreciation,
  assertOpeningPair,
  depreciationJournalLines,
  netBookValue,
  openingJournalLines,
  reclassJournalLines,
} from "./fixed-asset-math.ts";

test("opening needs both quantity and price", () => {
  assert.equal(assertOpeningPair(1, 43000).amount, 43000);
  assert.equal(assertOpeningPair(0, 0).amount, 0);
  assert.throws(() => assertOpeningPair(1, 0), /both opening quantity and price/);
  assert.throws(() => assertDepreciation(10000, 1000, 9500), /cannot be more than the current value/);
  assert.equal(assertDepreciation(10000, 1000, 0).newValue, 9000);
  assert.equal(assertDepreciation(10000, 1000, 2000).available, 8000);
  assert.throws(() => assertDepreciation(9000, 8000, 2000), /cannot be more than the current value/);
});

test("depreciation credits the contra account and leaves cost untouched", () => {
  const open = openingJournalLines("4005", "Vehicle", 1, 10000);
  const dep = depreciationJournalLines({
    contraCode: "4100",
    name: "Vehicle",
    netBookValue: 10000,
    amount: 1000,
  });
  const second = depreciationJournalLines({
    contraCode: "4100",
    name: "Vehicle",
    netBookValue: 9000,
    amount: 1000,
  });
  const lines = [...open, ...dep, ...second];
  const debit = lines.reduce((sum, line) => sum + line.debit, 0);
  const credit = lines.reduce((sum, line) => sum + line.credit, 0);
  assert.equal(debit, credit);
  assert.equal(dep.find((line) => line.code === "11013")?.debit, 1000);
  assert.equal(dep.find((line) => line.code === "4100")?.credit, 1000);
  assert.equal(dep.find((line) => line.code === "4005"), undefined);
  assert.equal(second.find((line) => line.code === "4100")?.credit, 1000);
  assert.equal(netBookValue(10000, -2000), 8000);
  assert.equal(accumulatedDepreciation(-2000), 2000);
  assert.equal(accumulatedDepreciation(50), -50);
  const moved = reclassJournalLines("4005", "4100", "Vehicle", 1000);
  assert.equal(moved.find((line) => line.code === "4005")?.debit, 1000);
  assert.equal(moved.find((line) => line.code === "4100")?.credit, 1000);
  assert.equal(moved.find((line) => line.code === "11013"), undefined);
  assert.throws(() => depreciationJournalLines({ contraCode: "4100", name: "Vehicle", netBookValue: 9000, amount: 9000.05 }), /cannot be more than the current value/);
});
