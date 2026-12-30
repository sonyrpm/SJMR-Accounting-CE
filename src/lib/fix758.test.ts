import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildAnalysis, monthName, type RawGroup } from "./analysis-report.ts";
import { analysisReportPack, analysisTitle } from "./analysis-report-pack.ts";
import { REPORT_SETS } from "./report-design.ts";
import { reportGroups } from "./report-catalog.ts";

const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const g = (key: string, name: string, net: number, notes = 0, docs = 1): RawGroup => ({ key, code: "", name, docs, qty: 0, net, tax: 0, total: net, notes });

test("Fix 758: net after notes, share and order", () => {
  const a = buildAnalysis({ groups: [g("1", "Small", 100), g("2", "Big", 900, 100), g("3", "Mid", 500)] });
  assert.deepEqual(a.rows.map((r) => r.name), ["Big", "Mid", "Small"]);
  assert.deepEqual(a.rows.map((r) => r.netAfter), [800, 500, 100]);
  assert.equal(a.totals.netAfter, 1400);
  assert.deepEqual(a.rows.map((r) => r.share), [57.1, 35.7, 7.1]);
  assert.deepEqual(a.rows.map((r) => r.rank), [1, 2, 3]);
  assert.deepEqual(buildAnalysis({ groups: [g("1", "B", 1), g("2", "A", 2)], order: "name" }).rows.map((r) => r.name), ["A", "B"]);
});

test("Fix 758: Top-N is cut by size whatever the list order, the rest becomes one row, totals stay the same", () => {
  const groups = [g("1", "A", 10), g("2", "B", 50), g("3", "C", 30), g("4", "D", 5, 2)];
  const all = buildAnalysis({ groups });
  const top = buildAnalysis({ groups, top: 2, order: "name" });
  assert.deepEqual(top.rows.map((r) => r.name), ["B", "C", "Others (2)"]);
  assert.equal(top.totals.netAfter, all.totals.netAfter);
  assert.equal(top.rows.find((r) => r.others)!.netAfter, 13);
  assert.equal(top.groupCount, 4);
  assert.equal(top.shownCount, 2);
  assert.equal(buildAnalysis({ groups, top: 10 }).rows.length, 4, "a limit above the number of groups gathers nothing");
});

test("Fix 758: the item view keeps the document discount and the notes that belong to no item, so the total ties", () => {
  const a = buildAnalysis({ groups: [g("i1", "Item 1", 1000)], unallocated: { discount: 50, notes: 100 } });
  assert.equal(a.rows.length, 3);
  assert.equal(a.totals.netAfter, 850);
  assert.ok(a.rows.at(-1)!.name.startsWith("Credit / debit notes"));
  assert.equal(monthName("2026-03"), "March 2026");
});

test("Fix 758: print, PDF and Excel come from the report platform, escaped, with the columns of the view", () => {
  const data = { ...buildAnalysis({ groups: [{ ...g("1", "A <b>x</b> & Co", 1250, 100, 2), code: "C1" }] }), side: "sales" as const, by: "party" as const, from: "2026-01-01", to: "2026-12-31" };
  const pack = analysisReportPack(data, "AED", { company_name: "Test Co" });
  assert.equal(pack.title, "Sales analysis by customer");
  assert.match(pack.fullHtml, /A &lt;b&gt;x&lt;\/b&gt; &amp; Co/);
  assert.ok(!pack.fullHtml.includes("<b>x</b>"));
  const sheet = pack.sheets[0]!;
  assert.ok(sheet.headers.includes("Customer") && sheet.headers.includes("Net after notes"));
  assert.ok(!sheet.headers.includes("Quantity"), "no quantity column outside the item view");
  const item = analysisReportPack({ ...data, by: "item" }, "AED", {});
  assert.ok(item.sheets[0]!.headers.includes("Quantity") && item.sheets[0]!.headers.includes("Item"));
  assert.ok(!item.sheets[0]!.headers.includes("Tax"));
  assert.equal(analysisTitle("purchases", "party", 10), "Purchase analysis by vendor · Top 10");
});

test("Fix 758: design sets, catalog, action and screen are wired", () => {
  assert.ok(REPORT_SETS["analysis-sales"] && REPORT_SETS["analysis-purchases"]);
  const ids = reportGroups({ payroll: false, tax: "vat" }).flatMap((x) => x.reports.map((r) => r.id));
  assert.ok(ids.includes("analysis-sales") && ids.includes("analysis-purchases"));
  const action = src("./server/analysis-report.ts");
  assert.match(action, /name: "analysis-report\.analysisReport"/);
  assert.match(action, /requireModule\(sql, context\.userId, "reports", "view"\)/);
  assert.match(src("../../desktop/server-fns-manifest.mjs"), /"analysis-report\.analysisReport"/);
  const page = src("../routes/_authed/reports.tsx");
  assert.match(page, /<AnalysisReportPanel/);
  assert.match(page, /"analysis-sales", "analysis-purchases"/);
});
