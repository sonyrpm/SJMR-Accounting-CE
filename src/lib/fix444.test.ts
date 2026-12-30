// Fix 444: P&L "Show stock workings": Opening stock + Purchases - Closing stock in Cost of sales, display only.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { presentStatement } from "./report-class.ts";
import { buildProfitAndLoss, type StatementBooks, type StatementLine } from "./financial-statement.ts";
import { buildStockWorkings, stockWorkingRows, type StockWorkingLine } from "./stock-workings.ts";

const INV = new Set(["3000"]);
const COGS = new Set(["12000"]);

// An example company, 1 Jan - 23 Nov 2026: bills 74,038.96 into stock, sales cost 34,882.17, a stock adjustment 3,890 to 11006.
const ledger: StockWorkingLine[] = [
  { voucherId: "b1", date: "2026-02-01", sourceType: "Purchase", code: "3000", name: "Inventory Asset", debit: 74038.96, credit: 0 },
  { voucherId: "b1", date: "2026-02-01", sourceType: "Purchase", code: "2010", name: "VAT (Receivable)", debit: 3701.95, credit: 0 },
  { voucherId: "b1", date: "2026-02-01", sourceType: "Purchase", code: "5000", name: "Accounts Payable", debit: 0, credit: 77740.91 },
  { voucherId: "i1", date: "2026-03-01", sourceType: "Invoice", code: "2000", name: "Accounts Receivable", debit: 1050, credit: 0 },
  { voucherId: "i1", date: "2026-03-01", sourceType: "Invoice", code: "10000", name: "Sales", debit: 0, credit: 1000 },
  { voucherId: "i1", date: "2026-03-01", sourceType: "Invoice", code: "6014", name: "VAT (PAYABLE)", debit: 0, credit: 50 },
  { voucherId: "i1", date: "2026-03-01", sourceType: "Invoice", code: "12000", name: "Cost of Goods Sold", debit: 34882.17, credit: 0 },
  { voucherId: "i1", date: "2026-03-01", sourceType: "Invoice", code: "3000", name: "Inventory Asset", debit: 0, credit: 34882.17 },
  { voucherId: "a1", date: "2026-11-23", sourceType: "InventoryAdjustment", code: "11006", name: "Repairs and Maintenance", debit: 3890, credit: 0 },
  { voucherId: "a1", date: "2026-11-23", sourceType: "InventoryAdjustment", code: "3000", name: "Inventory Asset", debit: 0, credit: 3890 },
];

test("stock workings from the Inventory account: opening + purchases - closing = stock used, split by where it was posted", () => {
  const w = buildStockWorkings(ledger, INV, COGS, "2026-01-01", "2026-11-23")!;
  assert.equal(w.opening, 0);
  assert.equal(w.purchases, 74038.96);
  assert.equal(w.closing, 35266.79);
  assert.equal(w.used, 38772.17, "same cost of goods sold as the periodic report");
  assert.equal(w.inCogs, 34882.17);
  assert.deepEqual(w.toOther, [{ code: "11006", name: "Repairs and Maintenance", amount: 3890 }]);
  assert.deepEqual(w.cogsAccounts, ["12000"]);
  // an earlier period gives the opening stock; later entries are left out
  const later = buildStockWorkings(ledger, INV, COGS, "2026-04-01", "2026-11-23")!;
  assert.equal(later.opening, 39156.79);
  assert.equal(later.purchases, 0);
  assert.equal(later.used, 3890);
  const rows = stockWorkingRows(w, 34882.17);
  assert.equal(rows.filter((r) => !r.total).reduce((s, r) => s + r.amount, 0).toFixed(2), "34882.17", "rows add up to the Cost of Goods Sold account");
  assert.equal(buildStockWorkings(ledger, new Set(), COGS, "2026-01-01", "2026-11-23"), null);
});

function books(): StatementBooks {
  const lines: StatementLine[] = [
    { code: "10000", name: "Sales", type: "REVENUE", balance: 101083.41, reportGroup: "income.sales" },
    { code: "12000", name: "Cost of Goods Sold", type: "EXPENSE", balance: 34882.17, reportGroup: "expense.purchase" },
    { code: "11016", name: "Sales Discount", type: "EXPENSE", balance: 811.49, reportGroup: "expense.direct" },
    { code: "11006", name: "Repairs and Maintenance", type: "EXPENSE", balance: 3890, reportGroup: "expense.indirect" },
  ];
  const p = presentStatement(lines);
  return {
    from: "2026-01-01", to: "2026-11-23",
    stockWorkings: buildStockWorkings(ledger, INV, COGS, "2026-01-01", "2026-11-23"),
    trading: { sales: p.sales, contra: p.contra, cogs: p.cogs, salesTotal: p.salesTotal, cogsTotal: p.cogsTotal, gross: p.gross },
    exceptions: p.exceptions,
    pl: { expenses: p.expenses, otherIncome: p.otherIncome, expTotal: p.expTotal, oth: p.oth, net: p.net },
    balance: { assets: [], liabilities: [], equity: [], assetTotal: 0, liabTotal: 0, equityTotal: 0, net: 0 },
  };
}

test("P&L with the switch shows Opening stock, Purchases and Less Closing stock in Cost of sales; totals and profit unchanged", () => {
  const data = books();
  const off = buildProfitAndLoss(data, { mode: "detailed" });
  const on = buildProfitAndLoss(data, { mode: "detailed", stockWorkings: true });
  assert.ok(!off.rows.some((r) => r.label === "Less: Closing stock"), "switch off: as before");
  assert.ok(off.rows.some((r) => r.code === "12000"));
  const get = (label: string) => on.rows.find((r) => r.label === label)?.amount;
  assert.equal(get("Opening stock"), 0);
  assert.equal(get("Add: Purchases (into stock)"), 74038.96);
  assert.equal(get("Less: Closing stock"), -35266.79);
  assert.equal(get("Stock used"), 38772.17);
  assert.equal(get("Less: stock used, posted to 11006 Repairs and Maintenance"), -3890);
  assert.ok(!on.rows.some((r) => r.code === "12000"), "the Cost of Goods Sold line is replaced by its workings");
  assert.ok(on.rows.some((r) => r.code === "11016"), "other cost lines stay");
  for (const key of ["cogs-total", "gross", "net"]) assert.equal(on.rows.find((r) => r.key === key)?.amount, off.rows.find((r) => r.key === key)?.amount, key);
  assert.ok(!on.rows.some((r) => r.kind === "note" && /not shown|difference/i.test(r.label)), "no gap note: workings add up");
  assert.match(on.html, /Less: Closing stock/);
});

test("wiring: server returns the workings, the report has the switch for print, PDF and Excel", () => {
  const ledgerSrc = readFileSync(new URL("./server/ledger.ts", import.meta.url), "utf8");
  assert.match(ledgerSrc, /stockWorkings,\n\s+trading:/);
  const reports = readFileSync(new URL("../routes/_authed/reports.tsx", import.meta.url), "utf8");
  assert.match(reports, /aria-label="Show stock workings"/);
  assert.match(reports, /sjmr\.pl-stock-workings/);
  assert.match(reports, /stockWorkings: d\.stockWorkings/);
  assert.match(reports, /stockWorkings=\{stockWorkings\}/);
});
