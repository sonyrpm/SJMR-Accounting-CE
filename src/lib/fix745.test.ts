import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setCurrencyDisplay } from "./currency-display.ts";
import { normalizeReportDesign, REPORT_SETS } from "./report-design.ts";
import { stockLayoutKinds, stockReportKey, stockReportPack } from "./stock-report-pack.ts";
import { tablePack } from "./report-tables.ts";
import { sampleReportDoc } from "./report-design-sample.ts";
import { platformArticleHtml } from "./report-platform.ts";

setCurrencyDisplay(null);
const company = { company_name: "Al Noor Trading LLC", address: "Ajman" };
const design = (reports: Record<string, unknown>) => normalizeReportDesign({ reports });

test("every stock, job and payroll report has a column set in Report design", () => {
  for (const kind of stockLayoutKinds()) assert.ok(REPORT_SETS[stockReportKey(kind)], `stock-${kind}`);
  for (const key of ["job-summary", "job-ledger", "job-profit", "job-billing", "job-invoices", "job-cost", "job-wip", "job-hours", "job-exceptions", "payroll-summary", "payroll-salary", "payroll-payments", "payroll-deductions", "payroll-accounts"]) {
    assert.ok(REPORT_SETS[key], key);
    const ids = REPORT_SETS[key]!.columns.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `${key} ids are unique`);
    const doc = sampleReportDoc(key, design({}), company);
    assert.ok(doc.columns.length > 0 && platformArticleHtml(doc, design({}), { inlineCss: true }).includes("<table"), `${key} has a preview`);
  }
});

test("the stock report columns equal the headers the server writes", () => {
  const headers: Record<string, string[]> = {
    summary: ["Code", "Name", "Category", "Qty", "Value", "Carrying cost"],
    ledger: ["Date", "Source", "In", "Out", "Cost", "Balance qty", "Balance value"],
    layers: ["Item", "Date", "Source", "Quantity left", "Unit cost", "Value"],
    average: ["Date", "Item", "Quantity", "Average", "Source"],
    profit: ["Code", "Name", "Sold qty", "Net sales", "COGS", "Gross profit"],
    moves: ["Date", "Item", "Type", "Quantity", "Cost", "Reference"],
    age: ["Item", "Bucket", "Quantity", "Value", "Basis"],
    low: ["Code", "Name", "On hand", "Minimum", "Short"],
    reconcile: ["Bridge", "Amount"],
    detail: ["Code", "Item", "Unit", "Opening qty", "Qty in", "Purchase amount", "Qty out", "Sale amount", "Closing qty"],
    party: ["Party", "Type", "Code", "Item", "Sold qty", "Sale amount", "Purchased qty", "Purchase amount"],
    adjustments: ["Reference", "Date", "Purpose", "Item", "Unit", "Entered", "Base change", "Quantity value", "Value residual", "Account", "Status"],
  };
  for (const [kind, list] of Object.entries(headers)) {
    const labels = REPORT_SETS[stockReportKey(kind)]!.columns.map((c) => c.label);
    assert.deepEqual(labels, list, kind);
  }
});

const summaryRows = [
  ["P1", "<i>Pump</i>", "Pumps", "10", "1250.50", "125.0500"],
  ["P2", "Valve", "Valves", "3.5", "40.00", "11.4286"],
];
const data = { note: "Method FIFO", headers: [], rows: summaryRows, count: 2 };

test("a stock report prints and exports with the company's columns", () => {
  const plain = stockReportPack("summary", data, "2026-01-01", "2026-12-14", "AED", company);
  assert.deepEqual(plain.sheets[0]!.headers, ["Code", "Name", "Category", "Qty", "Value", "Carrying cost"]);
  assert.equal(plain.sheets[0]!.rows[0]![3], 10, "Excel keeps quantities as numbers");
  assert.equal(plain.sheets[0]!.rows[1]![3], 3.5);
  assert.match(plain.fullHtml, /125\.0500/, "a carrying cost keeps its 4 decimals when printed");
  assert.ok(!plain.fullHtml.includes("<i>Pump</i>") && plain.fullHtml.includes("&lt;i&gt;Pump"));
  assert.match(plain.fullHtml, /Printed on/);
  const own = stockReportPack("summary", { ...data }, "2026-01-01", "2026-12-14", "AED", company);
  assert.equal(own.file, "stock-summary-2026-01-01-2026-12-14");
  const d = design({ "stock-summary": [{ id: "name", show: true }, { id: "value", show: true, label: "Stock value" }, { id: "code", show: false }] });
  const custom = tablePack({ reportKey: "stock-summary", title: "x", company, currency: "AED", rows: [{ name: "Pump", value: 5 }], excel: { name: "x", file: "x" }, design: d });
  assert.deepEqual(custom.sheets[0]!.headers, ["Name", "Stock value"]);
});

test("an empty quantity stays empty and the opening row of a ledger is kept", () => {
  const ledger = { note: "", headers: [], count: 2, rows: [["2026-01-01", "Opening", "", "", "", "5", "50.00"], ["2026-02-01", "Purchase", "5", "", "50.00", "10", "100.00"]] };
  const pack = stockReportPack("ledger", ledger, "2026-01-01", "2026-12-31", "AED", company);
  assert.equal(pack.sheets[0]!.rows[0]![2], "");
  assert.equal(pack.sheets[0]!.rows[1]![2], 5);
  assert.equal(pack.sheets[0]!.rows.length, 2);
});

test("job reports show only the columns the report gives and keep extra tables", () => {
  const src = readFileSync(new URL("../routes/_authed/reports.tsx", import.meta.url), "utf8");
  assert.match(src, /onlyColumns: data\.columns\.map/);
  assert.match(src, /reportKey: known \? data\.report : "job-summary"/);
  const pack = tablePack({
    reportKey: "job-summary", title: "Job summary", company, currency: "AED",
    rows: [{ job: "J1", customer: "A", status: "OPEN", revised: 1000, billed: 400, percent: "40%", unbilled: 600 }],
    totals: { job: "Total", revised: 1000 },
    onlyColumns: ["job", "customer", "status", "revised", "billed", "percent", "unbilled"],
    excel: { name: "Job summary", file: "job-summary" },
  });
  assert.deepEqual(pack.sheets[0]!.headers, ["Job", "Customer", "Status", "Revised contract", "Billed", "Billed %", "Unbilled"], "lifetime columns are left out when the report did not give them");
});

test("payroll views and stock panel use the common builder", () => {
  const src = readFileSync(new URL("../routes/_authed/reports.tsx", import.meta.url), "utf8");
  assert.match(src, /reportKey: `payroll-\$\{view\}`/);
  assert.ok(!src.includes("function packTable("));
  const panel = readFileSync(new URL("../components/stock-report-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /stockReportPack\(/);
  assert.ok(!panel.includes("reportShell"));
  const pay = tablePack({ reportKey: "payroll-payments", title: "Salary payments", company, currency: "AED", rows: [{ date: "2026-12-01", paymentNo: "SP-1", employee: "Ali", gross: 3000, deductions: 200, net: 2800, account: "1010", method: "Bank" }], excel: { name: "Pay", file: "pay" } });
  assert.deepEqual(pay.sheets[0]!.headers, ["Date", "Payment", "Employee", "Gross", "Deductions", "Net paid", "Account", "Method"]);
});
