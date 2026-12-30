import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { AGE_BANDS, bandOfDays, buildAgeing, daysBetween } from "./ageing-report.ts";
import { ageingReportPack } from "./ageing-report-pack.ts";
import { REPORT_SETS } from "./report-design.ts";
import { reportGroups } from "./report-catalog.ts";
import type { DueDoc } from "./due-report.ts";

const doc = (o: Partial<DueDoc>): DueDoc => ({
  id: "d", partyId: "p1", partyCode: "C1", partyName: "Alpha", number: "1", numberMissing: false,
  date: "2026-01-01", dueDate: null, total: 100, paid: 0, credit: 0, outstanding: 100, status: "Unpaid", ...o,
});
const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Fix 756: days and bands", () => {
  assert.equal(daysBetween("2026-12-01", "2026-12-31"), 30);
  assert.equal(daysBetween("2026-12-31", "2026-12-01"), -30);
  assert.deepEqual([-5, 0, 1, 30, 31, 60, 61, 90, 91].map(bandOfDays), ["current", "current", "d30", "d30", "d60", "d60", "d90", "d90", "over90"]);
});

test("Fix 756: due date decides the band; no due date falls back to the document date and is counted", () => {
  const asOf = "2026-12-15";
  const docs = [
    doc({ id: "a", date: "2026-12-01", dueDate: "2026-12-20", outstanding: 100 }), // not yet due: current
    doc({ id: "b", date: "2026-11-01", dueDate: "2026-12-05", outstanding: 50 }), // 10 days late
    doc({ id: "c", date: "2026-08-01", dueDate: null, outstanding: 25.5 }), // 136 days from the document date
  ];
  const due = buildAgeing(docs, { asOf, basis: "due" });
  assert.equal(due.fallbackCount, 1);
  const row = due.rows[0]!;
  assert.equal(row.current, 100);
  assert.equal(row.d30, 50);
  assert.equal(row.over90, 25.5);
  assert.equal(row.total, 175.5);
  assert.equal(row.oldestDays, 136);
  assert.equal(due.overdue, 75.5);
  const byDoc = buildAgeing(docs, { asOf, basis: "document" });
  assert.equal(byDoc.fallbackCount, 0);
  assert.equal(byDoc.rows[0]!.d30, 100); // 14 days since 12-01
  assert.equal(byDoc.rows[0]!.d90, 0);
});

test("Fix 756: bands add up to the total, over-settled and settled documents stay out, filter and order work", () => {
  const docs = [
    doc({ id: "1", partyId: "p1", partyName: "Zed", date: "2026-12-10", outstanding: 10.01 }),
    doc({ id: "2", partyId: "p1", partyName: "Zed", date: "2026-09-10", outstanding: 20.02 }),
    doc({ id: "3", partyId: "p2", partyName: "Alpha", partyCode: "C2", date: "2026-07-01", outstanding: 500 }),
    doc({ id: "4", partyId: "p2", partyName: "Alpha", partyCode: "C2", date: "2026-07-01", outstanding: -3 }),
    doc({ id: "5", partyId: "p3", partyName: "Gone", date: "2026-07-01", outstanding: 0.004 }),
  ];
  const r = buildAgeing(docs, { asOf: "2026-12-15", basis: "document" });
  assert.equal(r.discrepancyCount, 1);
  assert.equal(r.partyCount, 2);
  assert.equal(r.documentCount, 3);
  for (const row of r.rows) assert.equal(Math.round(AGE_BANDS.reduce((s, b) => s + row[b], 0) * 100), Math.round(row.total * 100));
  assert.equal(r.totals.total, 530.03);
  assert.deepEqual(r.rows.map((x) => x.partyName), ["Alpha", "Zed"]);
  assert.deepEqual(buildAgeing(docs, { asOf: "2026-12-15", basis: "document", sort: "total" }).rows.map((x) => x.partyName), ["Alpha", "Zed"]);
  assert.deepEqual(buildAgeing(docs, { asOf: "2026-12-15", basis: "document", q: "c2" }).rows.map((x) => x.partyName), ["Alpha"]);
  assert.equal(r.overduePct, Math.round((r.overdue / r.totals.total) * 1000) / 10);
});

test("Fix 756: print, PDF and Excel come from the report platform with the designed columns", () => {
  const r = buildAgeing([doc({ date: "2026-08-01", outstanding: 321.5, partyName: "A <b>x</b> & Co" })], { asOf: "2026-12-15", basis: "document" });
  const pack = ageingReportPack(r, "customers", "AED", { company_name: "Test Co" });
  assert.equal(pack.title, "Customer Ageing");
  assert.match(pack.fullHtml, /Customer Ageing/);
  assert.match(pack.fullHtml, /Over 90 days/);
  assert.match(pack.fullHtml, /A &lt;b&gt;x&lt;\/b&gt; &amp; Co/);
  assert.ok(!pack.fullHtml.includes("<b>x</b>"));
  const sheet = pack.sheets[0]!;
  assert.ok(sheet.headers.includes("Over 90 days"));
  assert.ok(sheet.headers.includes("Code") && sheet.headers.includes("Customer"));
  assert.ok(pack.sheets.some((s) => s.name === "Band share"));
  const vend = ageingReportPack(r, "vendors", "AED", {});
  assert.equal(vend.title, "Vendor Ageing");
  assert.ok(vend.sheets[0]!.headers.includes("Vendor"));
});

test("Fix 756: design sets, catalog, action and screen are wired", () => {
  assert.ok(REPORT_SETS["ageing-customers"] && REPORT_SETS["ageing-vendors"]);
  assert.deepEqual(REPORT_SETS["ageing-customers"]!.columns.slice(2, 7).map((c) => c.id), ["current", "d30", "d60", "d90", "over90"]);
  const ids = reportGroups({ payroll: false, tax: "vat" }).flatMap((g) => g.reports.map((x) => x.id));
  assert.ok(ids.includes("ageing-customers") && ids.includes("ageing-vendors"));
  const action = src("./server/ageing-report.ts");
  assert.match(action, /name: "ageing-report\.ageingReport"/);
  assert.match(action, /requireModule\(sql, context\.userId, "reports", "view"\)/);
  assert.match(src("../../desktop/server-fns-manifest.mjs"), /"ageing-report\.ageingReport"/);
  const page = src("../routes/_authed/reports.tsx");
  assert.match(page, /<AgeingReportPanel/);
  assert.match(page, /"ageing-customers", "ageing-vendors"/);
  assert.match(src("../routes/_authed/business-health.tsx"), /reportHref\("ageing-customers"\)/);
});
