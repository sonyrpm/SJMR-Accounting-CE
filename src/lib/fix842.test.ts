import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { duplicateKey } from "./petty-cash.ts";
import { pettyUnpostedWarning, warningHref, warningText } from "./dashboard-stats.ts";
import { pettyCashPack } from "./list-packs.ts";
import { activeReportDesign } from "./report-design.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 842: the duplicate key holds the amount, the description and the expense accounts", () => {
  const a = duplicateKey({ amount: 50, description: "", lines: [{ code: "9201" }] });
  assert.notEqual(a, duplicateKey({ amount: 50, description: "", lines: [{ code: "9202" }] }));
  assert.equal(a, duplicateKey({ amount: 50.0, description: "  ", lines: [{ code: "9201" }, { code: "9201" }] }));
  assert.equal(duplicateKey({ amount: 9, description: "Taxi  To SITE", lines: [{ code: "2" }, { code: "1" }] }), duplicateKey({ amount: 9, description: "taxi to site", lines: [{ code: "1" }, { code: "2" }] }));
});

test("Fix 842: the dashboard warning names the oldest month and opens Petty cash", () => {
  assert.equal(pettyUnpostedWarning([]), null);
  const w = pettyUnpostedWarning([{ month: "2026-11", people: 1, total: 15 }, { month: "2026-10", people: 2, total: 100 }])!;
  assert.deepEqual([w.month, w.parties, w.amount, w.count], ["2026-10", 2, 100, 2]);
  assert.equal(warningText(w, (n) => n.toFixed(2)), "Petty cash: October 2026 not posted · 2 people · 100.00 (2 months waiting)");
  assert.equal(warningHref(w, { from: "", to: "" }), "/expense-entry?tab=petty");
  assert.equal(warningText(pettyUnpostedWarning([{ month: "2026-11", people: 1, total: 15 }])!, (n) => n.toFixed(2)), "Petty cash: November 2026 not posted · 1 person · 15.00");
});

test("Fix 842: the statement Excel file carries the expense summary sheet", () => {
  const rows = [{ date: "2026-12-20", description: "", calc: "", expense: "Petrol", received: 0, paid: 25, balance: -25, kind: "PAID" as const, lines: [{ name: "Petrol", amount: 25 }] }];
  const make = (summary: boolean) => pettyCashPack({ personName: "Ali", month: "2026-12", monthLabel: "December 2026", carried: 0, received: 0, paid: 25, closing: -25, rows },
    { withCalc: true, currency: "AED", company: { company_name: "Test Co" }, design: activeReportDesign(), summary });
  assert.deepEqual(make(true).sheets.map((s) => s.name), ["Petty cash", "Expense summary"]);
  assert.deepEqual(make(false).sheets.map((s) => s.name), ["Petty cash"]);
});

test("Fix 842: the change log, the ledger check banner and the opening note", () => {
  const server = read("src/lib/server/petty-cash.ts");
  assert.ok(!server.includes("handover journal was reversed"));
  assert.match(server, /The earlier handover journal was deleted fully and a new one posted\./);
  assert.match(server, /same\.some\(e=>duplicateKey\(e\)===key\)/);
  const controls = read("src/components/petty-cash-controls.tsx");
  assert.match(controls, /data-petty-ledger=\{check\.difference === 0 \? "ok" : "diff"\}/);
  assert.match(controls, /The Petty cash account differs from the sheets by/);
  const page = read("src/components/petty-cash.tsx");
  assert.match(page, /canPostOpening=\{!!features\.opening\}/);
  assert.match(page, /Note only: this opening balance is not in the books/);
  const dash = read("src/lib/server/dashboard.ts");
  assert.match(dash, /if \(can\("pettyCash"\)\)/);
});
