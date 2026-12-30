import assert from "node:assert/strict";
import test from "node:test";
import { presentStatement } from "./report-class.ts";
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  statementAccountCodes,
  statementAmount,
  type StatementBooks,
  type StatementLine,
} from "./financial-statement.ts";

const when = "02/10/2026, 10:00:00";
const company = { company_name: "Sample Trading LLC", company_name_ar: "تجربة", currency: "AED" };

function booksFrom(lines: StatementLine[], extra: Partial<StatementBooks> = {}): StatementBooks {
  const presented = presentStatement(lines);
  return {
    from: "2026-01-01",
    to: "2026-10-02",
    company,
    trading: {
      sales: presented.sales,
      contra: presented.contra,
      cogs: presented.cogs,
      salesTotal: presented.salesTotal,
      cogsTotal: presented.cogsTotal,
      gross: presented.gross,
    },
    exceptions: presented.exceptions,
    pl: {
      expenses: presented.expenses,
      otherIncome: presented.otherIncome,
      expTotal: presented.expTotal,
      oth: presented.oth,
      net: presented.net,
    },
    balance: {
      assets: [],
      liabilities: [],
      equity: [],
      assetTotal: 0,
      liabTotal: 0,
      equityTotal: 0,
      net: 0,
    },
    ...extra,
  };
}

const tradingLines: StatementLine[] = [
  { code: "10000", name: "Sales", type: "REVENUE", balance: 77387.13, reportGroup: "income.sales" },
  { code: "12000", name: "Cost of Goods Sold", type: "EXPENSE", balance: 15738.58, reportGroup: "expense.purchase" },
  { code: "12001", name: "Inventory for Making RO", type: "EXPENSE", balance: 12651.43, reportGroup: "expense.purchase" },
  { code: "11016", name: "Sales Discount", type: "EXPENSE", balance: 646.41, reportGroup: "expense.indirect" },
  { code: "11023", name: "Pump Repair Charges", type: "EXPENSE", balance: 1296.41, reportGroup: "expense.direct" },
  { code: "11005", name: "Rent Expense", type: "EXPENSE", balance: 36057.59, reportGroup: "expense.indirect" },
];

test("profit and loss keeps the engine totals and does not move a named expense", () => {
  const data = booksFrom(tradingLines);
  const detailed = buildProfitAndLoss(data, { mode: "detailed", currency: "AED", company, generatedAt: when });
  const summary = buildProfitAndLoss(data, { mode: "summary", currency: "AED", company, generatedAt: when });
  assert.equal(detailed.rows.find((row) => row.key === "net")?.amount, data.pl.net);
  assert.equal(summary.rows.find((row) => row.key === "net")?.amount, data.pl.net);
  assert.equal(detailed.rows.find((row) => row.key === "gross")?.amount, data.trading.gross);
  assert.equal(detailed.rows.find((row) => row.key === "sales-total")?.amount, 77387.13);
  assert.equal(detailed.rows.find((row) => row.key === "cogs-total")?.amount, data.trading.cogsTotal);
  const discount = detailed.rows.find((row) => row.accountCode === "11016");
  assert.equal(discount?.band, "expense");
  assert.equal(discount?.amount, 646.41);
  assert.equal(detailed.rows.filter((row) => row.accountCode === "11016").length, 1);
  assert.equal(summary.rows.some((row) => row.accountCode === "11016"), false);
  assert.equal(statementAccountCodes(detailed.rows).length, new Set(statementAccountCodes(detailed.rows)).size);
  assert.match(detailed.html, /77,387\.13/);
  assert.match(detailed.html, /Amounts in AED/);
  assert.match(detailed.html, /For the period 01 January 2026 to 02 October 2026/);
  assert.match(detailed.html, /Sample Trading LLC/);
  assert.match(detailed.html, /تجربة/);
  assert.doesNotMatch(detailed.html, /A 10000|Total L\+E|\(77,387/);
  assert.match(detailed.file, /Sample-Trading-LLC-profit-and-loss-2026-01-01-to-2026-10-02/);
});

test("a kept sales deduction is subtracted once", () => {
  const data = booksFrom([
    { code: "10000", name: "Sales", type: "REVENUE", balance: 1000, reportGroup: "income.sales" },
    { code: "11016", name: "Sales Discount", type: "EXPENSE", balance: 100, reportGroup: "expense.indirect", pnlGroup: "contra_revenue", retainOverride: true },
  ]);
  const model = buildProfitAndLoss(data, { mode: "detailed", currency: "AED", company, generatedAt: when });
  assert.equal(data.trading.salesTotal, 900);
  assert.equal(model.rows.find((row) => row.key === "sales-total")?.label, "Net sales");
  assert.equal(model.rows.find((row) => row.accountCode === "11016")?.band, "revenue");
  assert.equal(model.rows.find((row) => row.accountCode === "11016")?.amount, -100);
  assert.equal(model.rows.some((row) => row.accountCode === "11016" && row.band === "expense"), false);
  assert.equal(model.rows.find((row) => row.key === "net")?.amount, data.pl.net);
});

test("a loss keeps its sign", () => {
  const data = booksFrom([
    { code: "10000", name: "Sales", type: "REVENUE", balance: 10, reportGroup: "income.sales" },
    { code: "11005", name: "Rent Expense", type: "EXPENSE", balance: 40, reportGroup: "expense.indirect" },
  ]);
  const model = buildProfitAndLoss(data, { mode: "detailed", currency: "AED", company, generatedAt: when });
  const net = model.rows.find((row) => row.key === "net");
  assert.equal(net?.label, "Net loss");
  assert.equal(net?.amount, -30);
  assert.match(model.html, /Net loss/);
  assert.match(model.html, /-30\.00/);
  assert.equal(statementAmount(-30), "-30.00");
});

test("balance sheet groups existing heads, indents a child once, and reconciles", () => {
  const assets: StatementLine[] = [
    { id: "bank", code: "1001", name: "Bank", type: "ASSET", balance: 50000, reportGroup: "asset.current.cash" },
    { id: "ar", code: "2000", name: "Receivables", type: "ASSET", balance: 20000, reportGroup: "asset.current.receivable" },
    { id: "cars", code: "4001", name: "Cars", type: "ASSET", balance: 30000, reportGroup: "asset.fixed" },
    { id: "car-a", code: "4001-001", name: "Car A", type: "ASSET", balance: 10000, reportGroup: "asset.fixed", parentId: "cars" },
    { id: "dep", code: "4100", name: "Depn - Cars", type: "ASSET", balance: -8000, reportGroup: "asset.fixed", accountKind: "accum-dep" },
    { id: "other", code: "8800", name: "Unassigned asset", type: "ASSET", balance: 1000 },
  ];
  const liabilities: StatementLine[] = [
    { id: "ap", code: "5000", name: "Payables", type: "LIABILITY", balance: 30000, reportGroup: "liability.current.payable" },
    { id: "vat", code: "6014", name: "VAT (PAYABLE)", type: "LIABILITY", balance: 5000, reportGroup: "liability.current.tax" },
    { id: "fta", code: "6015", name: "Federal Tax Authority - Payable", type: "LIABILITY", balance: 5000, reportGroup: "liability.current.tax" },
  ];
  const equity: StatementLine[] = [
    { id: "cap", code: "9000", name: "Capital", type: "EQUITY", balance: 52000, reportGroup: "equity.capital" },
  ];
  const data = booksFrom([], {
    balance: {
      assets,
      liabilities,
      equity,
      assetTotal: 103000,
      liabTotal: 40000,
      equityTotal: 63000,
      net: 11000,
    },
  });
  const detailed = buildBalanceSheet(data, { mode: "detailed", currency: "AED", company, generatedAt: when });
  const summary = buildBalanceSheet(data, { mode: "summary", currency: "AED", company, generatedAt: when });
  assert.equal(detailed.rows.find((row) => row.key === "asset-total")?.amount, 103000);
  assert.equal(summary.rows.find((row) => row.key === "asset-total")?.amount, 103000);
  assert.equal(detailed.rows.find((row) => row.key === "le-total")?.amount, 103000);
  assert.equal(detailed.rows.find((row) => row.key === "le-total")?.label, "Total liabilities and equity");
  assert.equal(detailed.rows.find((row) => row.key === "recon")?.amount, 0);
  assert.match(String(detailed.rows.find((row) => row.key === "recon")?.label), /Balanced/);
  const child = detailed.rows.find((row) => row.accountCode === "4001-001");
  const parent = detailed.rows.find((row) => row.accountCode === "4001");
  assert.ok(child && parent);
  assert.equal(child.band, "asset.noncurrent");
  assert.ok(child.depth > parent.depth);
  assert.equal(detailed.rows.filter((row) => row.accountCode === "4100").length, 1);
  assert.match(detailed.html, /Accumulated depreciation/);
  assert.match(detailed.html, /-8,000\.00/);
  assert.equal(detailed.rows.find((row) => row.accountCode === "8800")?.band, "asset.other");
  assert.equal(detailed.rows.filter((row) => row.code === "6014" || row.code === "6015").length, 2);
  assert.equal(summary.rows.some((row) => row.accountCode === "4001-001"), false);
  assert.equal(summary.rows.find((row) => row.key === "equity-total")?.amount, 63000);
  assert.equal(detailed.rows.filter((row) => row.key === "current-year").length, 1);
  assert.equal(detailed.rows.find((row) => row.key === "current-year")?.amount, 11000);
  assert.match(detailed.html, /As at 02 October 2026/);
  assert.match(detailed.html, /103,000\.00/);
  assert.doesNotMatch(detailed.html, /A 1001|L 5000|E 9000|Total L\+E/);
  assert.equal(statementAccountCodes(detailed.rows).filter((code) => code === "4001").length, 1);
});

test("a balance sheet difference stays visible", () => {
  const data = booksFrom([], {
    balance: {
      assets: [{ code: "1001", name: "Bank", type: "ASSET", balance: 10, reportGroup: "asset.current.cash" }],
      liabilities: [],
      equity: [],
      assetTotal: 10,
      liabTotal: 4,
      equityTotal: 5,
      net: 5,
    },
  });
  const model = buildBalanceSheet(data, { mode: "summary", currency: "AED", company, generatedAt: when });
  assert.equal(model.rows.find((row) => row.key === "recon")?.amount, 1);
  assert.match(String(model.rows.find((row) => row.key === "recon")?.label), /Out of balance/);
  assert.match(model.html, /No balancing entry was added/);
});

test("a review expense is shown once inside the result", () => {
  const data = booksFrom([
    { code: "10000", name: "Sales", type: "REVENUE", balance: 50, reportGroup: "income.sales" },
  ]);
  data.pl.expenses = [{ code: "99001", name: "Odd cost", type: "EXPENSE", balance: 15, review: true }];
  data.pl.expTotal = 15;
  data.pl.net = 35;
  const model = buildProfitAndLoss(data, { mode: "detailed", currency: "AED", company, generatedAt: when });
  const odd = model.rows.filter((row) => row.accountCode === "99001");
  assert.equal(odd.length, 1);
  assert.equal(odd[0].band, "expense");
  assert.match(model.html, /Unclassified — review/);
  assert.equal(model.rows.find((row) => row.key === "net")?.amount, 35);
});
