import assert from "node:assert/strict";
import test from "node:test";
import { presentStatement, resolvePlacement } from "./report-class.ts";

const operating = 37350;

function books(discountGroup: string, extra: { pnlGroup?: string; retainOverride?: boolean } = {}) {
  return presentStatement([
    { code: "10000", name: "Sales", type: "REVENUE", balance: 77387.13, reportGroup: "income.sales" },
    { code: "12000", name: "Cost of Goods Sold", type: "EXPENSE", balance: 15738.58, reportGroup: "expense.purchase" },
    { code: "12001", name: "Inventory for Making RO", type: "EXPENSE", balance: 12651.43, reportGroup: "expense.purchase" },
    { code: "11016", name: "Sales Discount", type: "EXPENSE", balance: 646.41, reportGroup: discountGroup, ...extra },
    { code: "11005", name: "Rent Expense", type: "EXPENSE", balance: operating, reportGroup: "expense.indirect" },
  ]);
}

test("purchase-group materials sit before gross profit and net profit stays the same", () => {
  const report = books("expense.indirect");
  assert.equal(report.cogs.some((row) => row.code === "12001"), true);
  assert.equal(report.expenses.some((row) => row.code === "12001"), false);
  assert.equal(report.cogsTotal, 28390.01);
  assert.equal(report.gross, 48997.12);
  assert.equal(report.expTotal, 37996.41);
  assert.equal(report.net, 11000.71);
  assert.equal(report.net, report.typedNet);
});

test("direct expenses follow the saved group, not the account name or code", () => {
  const direct = books("expense.direct");
  assert.equal(direct.cogs.some((row) => row.code === "11016"), true);
  assert.equal(direct.cogsTotal, 29036.42);
  assert.equal(direct.gross, 48350.71);
  assert.equal(direct.expTotal, 37350);
  assert.equal(direct.net, 11000.71);
  const back = books("expense.indirect");
  assert.equal(back.expenses.some((row) => row.code === "11016"), true);
  assert.equal(back.gross, 48997.12);
});

test("an explicit sales-discount role is deducted once and is not also an expense", () => {
  const report = books("expense.indirect", { pnlGroup: "contra_revenue", retainOverride: true });
  assert.equal(report.salesTotal, 76740.72);
  assert.equal(report.cogsTotal, 28390.01);
  assert.equal(report.gross, 48350.71);
  assert.equal(report.expTotal, 37350);
  assert.equal(report.net, 11000.71);
  assert.equal(report.expenses.some((row) => row.code === "11016"), false);
  assert.equal(report.cogs.some((row) => row.code === "11016"), false);
});

test("a hidden override does not beat the group the user saved", () => {
  const report = books("expense.direct", { pnlGroup: "operating_expense", retainOverride: false });
  assert.equal(report.cogs.some((row) => row.code === "11016"), true);
  assert.equal(resolvePlacement({
    code: "11016",
    type: "EXPENSE",
    reportGroup: "expense.direct",
    pnlGroup: "operating_expense",
  }).conflict, true);
});

test("renaming cost of goods does not move it, and an asset with that name stays off the P&L", () => {
  const renamed = resolvePlacement({
    code: "12000",
    type: "EXPENSE",
    reportGroup: "expense.purchase",
  });
  assert.equal(renamed.section, "cost.sales");
  const machine = presentStatement([
    { code: "4009", name: "Cost of goods machine", type: "ASSET", balance: 5000, reportGroup: "asset.fixed" },
    { code: "88001", name: "Site labour", type: "EXPENSE", balance: 10, reportGroup: "expense.direct" },
  ]);
  assert.equal(machine.cogs.some((row) => row.code === "4009"), false);
  assert.equal(machine.expenses.some((row) => row.code === "4009"), false);
  assert.equal(machine.cogs.some((row) => row.code === "88001"), true);
  assert.equal(machine.net, -10);
});

test("12001 without a saved group still uses the purchase head, not a hard-coded code list", () => {
  const place = resolvePlacement({ code: "12001", type: "EXPENSE" });
  assert.equal(place.groupId, "expense.purchase");
  assert.equal(place.section, "cost.sales");
  assert.equal(place.label.includes("Before gross profit"), true);
});
