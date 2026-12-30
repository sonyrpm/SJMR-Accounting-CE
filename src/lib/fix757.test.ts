import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCashFlow, compareStatements, dayBefore, previousRange, yearBefore } from "./comparative-report.ts";
import { cashFlowPack, comparativePack } from "./comparative-report-pack.ts";
import { buildBalanceSheet, buildProfitAndLoss, type StatementBooks, type StatementLine } from "./financial-statement.ts";
import { REPORT_SETS } from "./report-design.ts";
import { reportGroups } from "./report-catalog.ts";

const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const line = (code: string, name: string, type: string, balance: number, extra: Partial<StatementLine> = {}): StatementLine => ({ code, name, type, balance, ...extra });

function books(from: string, to: string, o: { sales: StatementLine[]; expenses?: StatementLine[]; cash: number; ar?: number; ap?: number; equity: number; fixed?: number }): StatementBooks {
  const salesTotal = o.sales.reduce((n, l) => n + l.balance, 0);
  const expTotal = (o.expenses || []).reduce((n, l) => n + l.balance, 0);
  const net = salesTotal - expTotal;
  const assets = [line("1001", "Cash", "ASSET", o.cash, { reportGroup: "asset.current.cash", accountKind: "cash" })];
  if (o.ar) assets.push(line("2000", "Accounts Receivable", "ASSET", o.ar, { reportGroup: "asset.current.receivable" }));
  if (o.fixed) assets.push(line("4000", "Equipment", "ASSET", o.fixed, { reportGroup: "asset.fixed", accountKind: "fixed-asset" }));
  const liabilities = o.ap ? [line("5000", "Accounts Payable", "LIABILITY", o.ap, { reportGroup: "liability.current.payable" })] : [];
  const assetTotal = assets.reduce((n, l) => n + l.balance, 0);
  const liabTotal = liabilities.reduce((n, l) => n + l.balance, 0);
  return {
    from, to,
    trading: { sales: o.sales, cogs: [], salesTotal, cogsTotal: 0, gross: salesTotal },
    pl: { expenses: o.expenses || [], otherIncome: [], expTotal, oth: 0, net },
    balance: { assets, liabilities, equity: [line("7000", "Capital", "EQUITY", o.equity)], assetTotal, liabTotal, equityTotal: o.equity + net, net },
  };
}

test("Fix 757: compare ranges and dates", () => {
  assert.deepEqual(previousRange("2026-02-01", "2026-03-31", "previous"), { from: "2025-12-04", to: "2026-01-31" });
  assert.deepEqual(previousRange("2026-01-01", "2026-12-14", "year"), { from: "2025-01-01", to: "2025-12-14" });
  assert.equal(yearBefore("2024-02-29"), "2023-02-28");
  assert.equal(dayBefore("2026-03-01"), "2026-02-28");
  assert.deepEqual(previousRange("2026-01-01", "2026-01-31", "custom", { from: "2025-06-01", to: "2025-06-30" }), { from: "2025-06-01", to: "2025-06-30" });
});

test("Fix 757: a row only one period has is placed after the row before it; change and percent are right", () => {
  const cur = books("2026-01-01", "2026-12-31", { sales: [line("9000", "Sales", "REVENUE", 1200)], expenses: [line("8001", "Rent", "EXPENSE", 300)], cash: 900, equity: 0 });
  const old = books("2025-01-01", "2025-12-31", { sales: [line("9000", "Sales", "REVENUE", 1000)], expenses: [line("8001", "Rent", "EXPENSE", 200), line("8002", "Old repairs", "EXPENSE", 50)], cash: 0, equity: 0 });
  const rows = compareStatements(buildProfitAndLoss(cur, { mode: "detailed" }), buildProfitAndLoss(old, { mode: "detailed" }));
  const keys = rows.map((r) => r.key);
  assert.ok(keys.includes("8002") || rows.some((r) => r.code === "8002"), "the account only last year had is listed");
  const sales = rows.find((r) => r.key === "sales-total")!;
  assert.deepEqual([sales.current, sales.previous, sales.change, sales.pct], [1200, 1000, 200, 20]);
  const net = rows.find((r) => r.key === "net")!;
  assert.deepEqual([net.current, net.previous, net.change], [900, 750, 150]);
  const onlyOld = rows.find((r) => r.code === "8002")!;
  assert.equal(onlyOld.current, null);
  assert.equal(onlyOld.previous, 50);
  assert.deepEqual([onlyOld.change, onlyOld.pct], [-50, -100]);
  // nothing the other period lacks is dropped from the total column
  assert.equal(rows.filter((r) => r.key === "net").length, 1);
});

test("Fix 757: cash flow follows the balance sheet and adds up", () => {
  const open = books("2026-01-01", "2026-01-01", { sales: [], cash: 1000, equity: 1000 });
  const close = books("2026-01-02", "2026-03-31", { sales: [line("9000", "Sales", "REVENUE", 1000)], expenses: [line("8001", "Rent", "EXPENSE", 200), line("8002", "Depreciation", "EXPENSE", 100)], cash: 1000 + 800 - 700 + 0, ar: 400, ap: 150, fixed: 700 - 100, equity: 1000 });
  // cash: +profit 700 (+dep 100 = 800 before receivable / payable), receivable -400, payable +150, equipment bought 700 (net 600 after depreciation)
  const flow = buildCashFlow(open, { ...close, balance: { ...close.balance, assets: close.balance.assets.map((l) => (l.code === "1001" ? { ...l, balance: 1000 + 700 + 100 - 400 + 150 - 700 } : l)) } }, close);
  assert.equal(flow.operating, 700 + 100 - 400 + 150);
  assert.equal(flow.investing, -700);
  assert.equal(flow.financing, 0);
  assert.equal(flow.difference, 0);
  const text = flow.rows.map((r) => r.label).join("|");
  assert.match(text, /Add: depreciation and amortisation/);
  assert.match(text, /Purchase of non-current assets/);
});

test("Fix 757: print, PDF and Excel come from the report platform with the designed columns", () => {
  const cur = buildProfitAndLoss(books("2026-01-01", "2026-12-31", { sales: [line("9000", "Sales <b>&</b>", "REVENUE", 1200)], cash: 1200, equity: 0 }), { mode: "detailed", currency: "AED" });
  const old = buildProfitAndLoss(books("2025-01-01", "2025-12-31", { sales: [line("9000", "Sales <b>&</b>", "REVENUE", 1000)], cash: 1000, equity: 0 }), { mode: "detailed", currency: "AED" });
  const pack = comparativePack("pl", compareStatements(cur, old), cur, old, "AED", { company_name: "Test Co" });
  assert.equal(pack.title, "Comparative Profit and Loss");
  assert.match(pack.fullHtml, /Comparative Profit and Loss/);
  assert.match(pack.fullHtml, /Sales &lt;b&gt;&amp;&lt;\/b&gt;/);
  assert.ok(!pack.fullHtml.includes("<b>&</b>"));
  const sheet = pack.sheets[0]!;
  assert.ok(sheet.headers.includes("Change") && sheet.headers.includes("Change %"));
  assert.ok(sheet.headers.some((h) => /2026/.test(h)) && sheet.headers.some((h) => /2025/.test(h)), "the columns carry the period names");
  const flow = buildCashFlow(books("2026-01-01", "2026-01-01", { sales: [], cash: 0, equity: 0 }), books("2026-01-02", "2026-02-01", { sales: [], cash: 0, equity: 0 }), books("2026-01-02", "2026-02-01", { sales: [], cash: 0, equity: 0 }));
  const cf = cashFlowPack(flow, "AED", {});
  assert.equal(cf.title, "Cash Flow Statement");
  assert.match(cf.fullHtml, /Net cash from operating activities/);
  const bs = comparativePack("bs", compareStatements(buildBalanceSheet(books("2026-01-01", "2026-12-31", { sales: [], cash: 5, equity: 5 }), {}), buildBalanceSheet(books("2025-01-01", "2025-12-31", { sales: [], cash: 3, equity: 3 }), {})), buildBalanceSheet(books("2026-01-01", "2026-12-31", { sales: [], cash: 5, equity: 5 }), {}), buildBalanceSheet(books("2025-01-01", "2025-12-31", { sales: [], cash: 3, equity: 3 }), {}), "AED", {});
  assert.equal(bs.title, "Comparative Balance Sheet");
});

test("Fix 757: design sets, catalog and screen are wired; the existing statements are untouched", () => {
  for (const k of ["comparative-pl", "comparative-bs", "cash-flow"]) assert.ok(REPORT_SETS[k], k);
  const ids = reportGroups({ payroll: false, tax: "vat" }).flatMap((g) => g.reports.map((x) => x.id));
  for (const id of ["comparative-pl", "comparative-bs", "cash-flow", "pl", "bs"]) assert.ok(ids.includes(id), id);
  const page = src("../routes/_authed/reports.tsx");
  assert.match(page, /<ComparativeReportPanel/);
  assert.match(page, /"comparative-pl", "comparative-bs", "cash-flow"/);
  assert.match(src("../components/comparative-report-panel.tsx"), /financialReport\(\{ data: \{ from: d, to: d \} \}\)/);
});
