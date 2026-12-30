import assert from "node:assert/strict";
import test from "node:test";
import { balanceSide, chooseAccountCode, renameDecision, reportGroupFor } from "./chart-setup.ts";

test("chart groups keep vat and new expenses in the requested places", () => {
  assert.equal(reportGroupFor("2010", "ASSET"), "asset.current.tax");
  assert.equal(reportGroupFor("6014", "LIABILITY"), "liability.current.tax");
  assert.equal(reportGroupFor("6015", "LIABILITY"), "liability.current.tax");
  assert.equal(reportGroupFor("11012", "EXPENSE"), "expense.indirect");
  assert.equal(reportGroupFor("11022", "EXPENSE"), "expense.indirect");
  assert.equal(reportGroupFor("11023", "EXPENSE"), "expense.direct");
  assert.equal(reportGroupFor("11026", "EXPENSE"), "expense.indirect");
  assert.equal(reportGroupFor("11006", "EXPENSE"), "expense.indirect");
  assert.equal(reportGroupFor("9999", "ASSET"), "asset.other");
});

test("renames only the original default names and does not reuse a taken code", () => {
  assert.equal(renameDecision("Fees", "fees", "Fees and Pass"), "rename");
  assert.equal(renameDecision("Fees and Pass", "fees", "Fees and Pass"), "already");
  assert.equal(renameDecision("Municipality fees", "fees", "Fees and Pass"), "keep");
  assert.equal(renameDecision("VAT Tax (Receivable)", "vat tax (receivable)", "VAT (Receivable)"), "rename");
  assert.equal(renameDecision("FTA - VAT PAYABLE", "fta - vat payable", "VAT (PAYABLE)"), "rename");
  const used = new Set(["11022", "6015"]);
  assert.equal(chooseAccountCode(used, ["11022", "11029"]), "11029");
  assert.equal(chooseAccountCode(used, ["6015", "6016"]), "6016");
  const side = balanceSide("LIABILITY", -20);
  assert.equal(side.side, "Dr");
  assert.equal(side.amount, 20);
});
