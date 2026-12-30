import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { pettyAutoDescription, pettyCashPack, pettyExpenseSummary, type PettySheetRow } from "./list-packs.ts";
import { activeReportDesign } from "./report-design.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const base = { date: "2026-11-05", description: "", calc: "", expense: "", received: 0, paid: 0, balance: 0 };
// Invented example: 90 spent before 200 is received, then 30 more.
const rows: PettySheetRow[] = [
  { ...base, time: "08:15", calc: "40+50", expense: "Split (2)", paid: 90, balance: -90, kind: "PAID",
    lines: [{ name: "Fuel", amount: 40 }, { name: "Parking", amount: 50 }], split: [{ name: "Fuel", amount: 40, calc: "15+25" }, { name: "Parking", amount: 50 }] },
  { ...base, time: "09:30", expense: "From Main cash", received: 200, balance: 110, kind: "RECEIVED", source: "Main cash" },
  { ...base, time: "10:00", expense: "Fuel", paid: 30, balance: 80, kind: "PAID", lines: [{ name: "Fuel", amount: 30 }] },
];
const pack = (opts: { summary?: boolean; compact?: boolean } = {}) => pettyCashPack({ personName: "Omar K", month: "2026-11", monthLabel: "November 2026", carried: 0, received: 200, paid: 120, closing: 80, rows },
  { withCalc: true, currency: "AED", company: { company_name: "Test Co" }, design: activeReportDesign(), ...opts });

test("Fix 841: an empty description is filled in, and money received has no expense", () => {
  const html = pack().fullHtml;
  for (const text of ["Expenses · 2 items", "Cash received from Main cash", "Cash paid"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("From Main cash"), "the cash account is not printed in the Expense column");
  assert.equal(pettyAutoDescription({ kind: "PAID", bill: "PB-45" }), "Purchase bill PB-45");
  assert.equal(pettyAutoDescription({ kind: "RETURNED", source: "Main cash" }), "Cash returned to Main cash");
});

test("Fix 841: split lines show their own sum; a minus balance is red and explained once", () => {
  const html = pack().fullHtml;
  assert.match(html, /Fuel<\/div><b>(?:(?!<\/b>).)*40\.00<\/b><i>\(15\+25\)<\/i>/);
  assert.match(html, /<td class="num pc-neg">(?:(?!<\/td>).)*-90\.00<\/td>/);
  assert.equal(html.match(/class="pc-warn"/g)?.length, 1);
  assert.ok(html.includes("The balance went below zero on 05/11/2026 at 08:15"));
});

test("Fix 841: the expense summary adds up to Paid and can be switched off", () => {
  assert.deepEqual(pettyExpenseSummary(rows).map((r) => [r.name, r.items, r.amount]), [["Fuel", 2, 70], ["Parking", 1, 50]]);
  assert.ok(pack().fullHtml.includes('<h2 class="pc-sumhead">Expense summary</h2>'));
  assert.ok(!pack({ summary: false }).fullHtml.includes("Expense summary"));
  assert.ok(!pack({ compact: true }).fullHtml.includes("Expense summary"));
});

test("Fix 835 and 841 in the Community Edition: reports and statement choices, no WhatsApp sharing", () => {
  const page = read("src/components/petty-cash.tsx"), reports = read("src/components/petty-reports.tsx");
  assert.match(page, /summary: withSummary/);
  assert.match(page, /\.\.\.\(approvedBy\?\["Approved by"\]:\[\]\)/);
  assert.match(page, /onClick=\{\(\)=>setReportsOpen\(true\)\}>Reports</);
  assert.doesNotMatch(page + reports, /whatsapp/i);
});
