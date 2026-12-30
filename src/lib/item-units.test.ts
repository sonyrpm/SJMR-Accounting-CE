import assert from "node:assert/strict";
import test from "node:test";
import {
  baseQuantity,
  chooseFactor,
  factorFromRelation,
  lineStockFactor,
  masterPriceForUnit,
  packLabel,
  relationLabel,
  returnSlice,
  switchKeepingPhysical,
  unitsEquivalent,
  cwvLineFactor,
  cwvTargetConversion,
} from "./item-units.ts";

test("two items keep their own carton size", () => {
  const ten = factorFromRelation("NOS", "CTN", 1, "CTN", 10, "NOS");
  const twentyFive = factorFromRelation("NOS", "CTN", 1, "CTN", 25, "NOS");
  assert.equal(ten.ok && ten.factor, 10);
  assert.equal(twentyFive.ok && twentyFive.factor, 25);
  assert.equal(baseQuantity(2, 10) + baseQuantity(3, 1), 23);
  assert.equal(100 - 23, 77);
  assert.equal(baseQuantity(2, 25), 50);
  assert.equal(100 - 50, 50);
});

test("purchase of 5 cartons keeps inventory value", () => {
  const factor = 10;
  const entered = 5;
  const rate = 100;
  const base = baseQuantity(entered, factor);
  const value = entered * rate;
  assert.equal(base, 50);
  assert.equal(value, 500);
  assert.equal(value / base, 10);
});

test("switching unit keeps the physical quantity and the amount", () => {
  const next = switchKeepingPhysical(3, 100, 10, 1);
  assert.equal(next.ok, true);
  if (!next.ok) return;
  assert.equal(next.quantity, 30);
  assert.equal(next.unitPrice, 10);
  assert.equal(Math.round(next.quantity * next.unitPrice * 100) / 100, 300);
});

test("an existing carton base stores the piece as a fraction", () => {
  const pcs = factorFromRelation("CTN", "PCS", 1, "CTN", 10, "PCS");
  assert.equal(pcs.ok && pcs.factor, 0.1);
  assert.equal(relationLabel("CTN", "PCS", 0.1), "1 CTN = 10 PCS");
  assert.equal(relationLabel("NOS", "CTN", 25), "1 CTN = 25 NOS");
  assert.equal(baseQuantity(10, 0.1), 1);
});

test("none and a blank unit stay at factor 1", () => {
  const none = chooseFactor({ requestedUnit: "", baseUnit: "NOS", active: [] });
  assert.deepEqual(none, { ok: true, unit: "NOS", factor: 1 });
  const zero = factorFromRelation("NOS", "CTN", 1, "CTN", 0, "NOS");
  assert.equal(zero.ok, false);
  const unknown = chooseFactor({ requestedUnit: "CTN", baseUnit: "NOS", active: [] });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.match(unknown.error, /not set up/);
});

test("a saved factor is kept when the unit is unchanged and the current mapping is used when it changes", () => {
  const active = [{ unit: "CTN", factor: 25 }];
  const kept = chooseFactor({
    requestedUnit: "CTN",
    baseUnit: "NOS",
    savedUnit: "CTN",
    savedFactor: 10,
    hasSaved: true,
    active,
  });
  assert.deepEqual(kept, { ok: true, unit: "CTN", factor: 10 });
  const legacy = chooseFactor({
    requestedUnit: "NOS",
    baseUnit: "NOS",
    savedUnit: "NOS",
    savedFactor: null,
    hasSaved: true,
    active,
  });
  assert.deepEqual(legacy, { ok: true, unit: "NOS", factor: 1 });
  const changed = chooseFactor({
    requestedUnit: "CTN",
    baseUnit: "NOS",
    savedUnit: "NOS",
    savedFactor: 1,
    hasSaved: true,
    active,
  });
  assert.deepEqual(changed, { ok: true, unit: "CTN", factor: 25 });
  assert.equal(unitsEquivalent("", "CTN"), true);
  assert.equal(unitsEquivalent("CTN", "NOS"), false);
  assert.equal(unitsEquivalent("CTN", "CTN"), true);
});

test("pack label is only the carton split when the factor is greater than one", () => {
  assert.equal(packLabel(47, "NOS", "CTN", 10), "47 NOS = 4 CTN + 7 NOS");
  assert.equal(packLabel(47, "CTN", "PCS", 0.1), null);
  assert.equal(packLabel(47, "NOS", null, 10), null);
});

test("price memory does not treat a carton price as a piece price", () => {
  const item = { unit: "NOS", secondary_unit: "CTN", secondary_factor: 10, unit_price: 10, cost_price: 8, secondary_sales_price: 100 };
  assert.equal(masterPriceForUnit(item, "sales", "NOS"), 10);
  assert.equal(masterPriceForUnit(item, "sales", "CTN"), 100);
  assert.equal(masterPriceForUnit({ ...item, secondary_sales_price: null }, "sales", "CTN"), 100);
  assert.equal(lineStockFactor({ unitCode: "NOS", unitFactor: null }, item), 1);
  assert.equal(lineStockFactor({ unitCode: "CTN", unitFactor: null }, item), 10);
  assert.equal(lineStockFactor({ unitCode: "CTN", unitFactor: 10 }, { ...item, secondary_factor: 25 }), 10);
});

test("a return uses the saved base quantity, not today's factor", () => {
  const full = returnSlice({
    enteredQty: 2,
    factor: 10,
    baseQty: 20,
    priorBase: 0,
    unitPrice: 100,
    wantedEntered: null,
    moneyRemain: 100,
  });
  assert.equal(full.entered, 1);
  assert.equal(full.base, 10);
  const legacy = returnSlice({
    enteredQty: 4,
    factor: null,
    baseQty: null,
    priorBase: 1,
    unitPrice: 25,
    wantedEntered: null,
    moneyRemain: 100,
  });
  assert.equal(legacy.entered, 3);
  assert.equal(legacy.base, 3);
});

test("cwv carton lines normalise to NOS and a can stays a can", () => {
  const spun = cwvTargetConversion("Ctn", "Nos", 10);
  const yarn = cwvTargetConversion("Ctn", "Nos", 25);
  assert.equal(spun.ok && spun.targetBase, "NOS");
  assert.equal(spun.ok && spun.secondaryFactor, 10);
  assert.equal(yarn.ok && yarn.secondaryFactor, 25);
  if (!spun.ok) return;
  assert.equal(cwvLineFactor({ enteredUnit: "Ctn", targetBase: spun.targetBase, secondary: spun.secondary, secondaryFactor: spun.secondaryFactor }), 10);
  assert.equal(cwvLineFactor({ enteredUnit: "Nos", targetBase: spun.targetBase, secondary: spun.secondary, secondaryFactor: spun.secondaryFactor }), 1);
  const can = cwvTargetConversion("Can", "Kg", 25);
  assert.equal(can.ok && can.pieceNormalized, false);
  assert.equal(can.ok && can.targetBase, "CAN");
  assert.equal(can.ok && can.secondaryFactor, 0.04);
  const inverse = cwvTargetConversion("Nos", "Ctn", 0.1);
  assert.equal(inverse.ok && inverse.secondaryFactor, 10);
  if (!can.ok) return;
  assert.equal(relationLabel(can.targetBase, can.secondary, can.secondaryFactor), "1 CAN = 25 KG");
});
