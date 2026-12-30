import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setCurrencyDisplay } from "./currency-display.ts";
import { normalizeReportDesign, REPORT_SETS } from "./report-design.ts";
import { reportFrame } from "./report-export.ts";
import { healthPrintHtml } from "./business-health-pack.ts";
import { tablePack } from "./report-tables.ts";
import { salaryStatementHtml, advanceHistoryHtml } from "./payroll-print.ts";

setCurrencyDisplay(null);
const company = { company_name: "Al Noor <Trading> LLC", address: "Ajman" };
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("reportFrame puts a free body inside the report platform chrome", () => {
  const html = reportFrame("Year-End Closing", company, "<h2>Checks</h2><ul><li>ok</li></ul>", { currency: "AED", period: "2026-01-01 – 2026-12-31" });
  assert.match(html, /class="rp-bar"/);
  assert.match(html, /Printed on/);
  assert.match(html, /Al Noor &lt;Trading&gt; LLC/);
  assert.ok(!html.includes("<Trading>"));
  assert.match(html, /<h1>Year-End Closing<\/h1>/);
  assert.match(html, /<h2>Checks<\/h2>/);
  assert.match(html, /Currency AED/);
  assert.ok(!html.includes("<table><thead></thead>"), "no empty main table");
});

test("the design (accent colour, footer text, page numbers) reaches a framed report", () => {
  const design = normalizeReportDesign({ look: { accent: "#7a1f5c" }, footer: { text: "{company} · confidential", pages: "x-of-y" } });
  const html = reportFrame("Manufacturing M-1", company, "<p>Body</p>", { design });
  assert.match(html, /#7a1f5c/i);
  assert.match(html, /confidential/);
  assert.match(html, /counter\(page\)/);
});

const health = {
  today: "2026-12-14", from: "2026-11-01", to: "2026-11-30", prevFrom: "2026-10-01", prevTo: "2026-10-31", kind: "month", balancesAsOf: "2026-12-14", generatedAt: "", thresholds: {},
  figures: { netSales: 1000, prevNetSales: 800, cogs: 600, prevCogs: 500, grossMargin: 40, prevGrossMargin: 37.5, netProfit: 200, prevNetProfit: 100, cash: 500, inventory: 300, slowStockValue: 20, receivables: { total: 400, overdue: 100, bands: [], docCount: 3 }, payables: { total: 250, overdue: 0, bands: [], docCount: 2 }, wc: { dso: 20, dpo: 30, dio: 40, ccc: 30, currentRatio: 1.5, cashCoverDays: 25 } },
  taxPayable: 50, taxFiledTo: "", expenses: 100, trend: [], wc: { dso: 20, dpo: 30, dio: 40, ccc: 30, currentRatio: 1.5, cashCoverDays: 25 },
  receivables: { total: 400, overdue: 100, docCount: 3, bands: [{ label: "0-30", amount: 300, count: 2 }, { label: "31-60", amount: 100, count: 1 }] },
  payables: { total: 250, overdue: 0, docCount: 2, bands: [{ label: "0-30", amount: 250, count: 2 }] },
  outlook: { from: "", to: "", payable: [], receivable: [] }, slowStock: { items: [], others: { count: 0, value: 0 } },
  findings: [{ level: "warn", title: "Slow <stock>", text: "20 slow", evidence: [] }], verdict: { headline: "Healthy", text: "Good month." }, quality: {}, notes: ["Net of tax."],
};

test("Business Health prints through the report platform and keeps its figures", () => {
  const html = healthPrintHtml(health as never, { company, currency: "AED", taxWord: "VAT", fmt: (n) => n.toFixed(2) });
  assert.match(html, /class="rp-bar"/);
  assert.match(html, /Printed on/);
  assert.match(html, /Business Health 2026-11-01 to 2026-11-30/);
  assert.match(html, /1000\.00/);
  assert.match(html, /Slow &lt;stock&gt;/);
  assert.ok(!html.includes("Slow <stock>"));
  assert.match(html, /Who owes you, by age of the invoice/);
});

test("payroll statements use the report platform and right-align their money headings", () => {
  const st = salaryStatementHtml(company, { employee: { name: "Ali", employeeCode: "E1", designation: "Fitter" }, runs: [{ runNo: "R1", from: "2026-11-01", to: "2026-11-30", status: "POSTED", workedDays: 26, otHours: 2, finalSalary: 3000 }], payments: [], earned: 3000, paid: 0, outstanding: 3000 });
  assert.match(st, /class="rp-bar"/);
  assert.match(st, /E1 · Ali · Fitter/);
  assert.match(st, /<th class="num">Final<\/th>/);
  const adv = advanceHistoryHtml(company, { name: "Ali", code: "E1", events: [] });
  assert.match(adv, /class="rp-bar"/);
  assert.match(adv, /E1 · Ali/);
});

test("the audit trail and the histories have column sets and print from them", () => {
  for (const key of ["audit-trail", "invoice-history", "receipt-history"]) assert.ok(REPORT_SETS[key], key);
  const d = normalizeReportDesign({ reports: { "audit-trail": [{ id: "when", show: true }, { id: "action", show: true, label: "What happened" }] } });
  const pack = tablePack({ reportKey: "audit-trail", title: "Audit Trail", company, currency: "AED", rows: [{ when: "2026-12-01 10:00", action: "Saved <i>", user: "admin" }], excel: { name: "Activity", file: "a" }, design: d });
  assert.deepEqual(pack.sheets[0]!.headers, ["When", "What happened"]);
  assert.match(pack.fullHtml, /Saved &lt;i&gt;/);
});

test("the screens use the platform builders", () => {
  assert.match(src("./business-health-pack.ts"), /reportFrame\(/);
  assert.doesNotMatch(src("./business-health-pack.ts"), /reportShell/);
  assert.match(src("../routes/_authed/year-end.tsx"), /reportFrame\("Year-End Closing"/);
  assert.match(src("../routes/_authed/manufacturing.tsx"), /reportFrame\(`Manufacturing/);
  assert.doesNotMatch(src("../routes/_authed/manufacturing.tsx"), /reportShell/);
  assert.match(src("../routes/_authed/logs.tsx"), /reportKey: "audit-trail"/);
  const hist = src("../components/customer-history.tsx");
  assert.match(hist, /reportKey: "invoice-history"/);
  assert.match(hist, /reportKey: "receipt-history"/);
  assert.doesNotMatch(hist, /function reportHtml/);
});
