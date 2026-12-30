import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildSheet, type PettyEntry } from "./petty-cash.ts";
import { pettyCashPack } from "./list-packs.ts";
import { activeReportDesign } from "./report-design.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const e = (o: Partial<PettyEntry>): PettyEntry => ({ id: "e", personId: "p1", date: "2026-12-04", time: "15:30", kind: "PAID", description: "Fuel", calc: "", amount: 105, lines: [{ code: "9202", amount: 105 }], fromAccount: "", voucherId: "", jvNo: "", cohSentAt: "", postId: "", ...o });
const person = { id: "p1", name: "Omar K", opening: 200, openingDate: "", active: true };
const pack = (entries: PettyEntry[], posted?: string) => {
  const sheet = buildSheet(person, entries, "2026-12", () => "Vehicle fuel", (c) => c);
  return pettyCashPack({ personName: "Omar K", month: "2026-12", monthLabel: "December 2026", carried: sheet.carried, received: sheet.received, paid: sheet.paid, closing: sheet.closing, posted,
    rows: sheet.rows.map((r) => ({ date: r.date, time: r.time, description: r.description, calc: r.calcText, expense: r.expenseLabel, received: r.received, paid: r.paid, balance: r.balance })) },
  { withCalc: false, currency: "AED", company: { company_name: "Test Co" }, design: activeReportDesign() });
};

test("Fix 826: a cash purchase shows its supplier on the sheet and the printed statement", () => {
  const sheet = buildSheet(person, [e({ purchaseBill: true, purchaseId: "pb1", billNumber: "1234", supplierName: "Al Noor Trading" })], "2026-12", () => "Vehicle fuel", (c) => c);
  assert.equal(sheet.rows[0].expenseLabel, "Vehicle fuel · Cash purchase · Bill 1234 · Al Noor Trading");
  const plain = buildSheet(person, [e({ purchaseBill: true, billNumber: "1234" })], "2026-12", () => "Vehicle fuel", (c) => c);
  assert.equal(plain.rows[0].expenseLabel, "Vehicle fuel · Purchase bill · 1234", "a bill typed by number only stays as before");
  assert.ok(pack([e({ purchaseBill: true, purchaseId: "pb1", billNumber: "1234", supplierName: "Al Noor Trading" })]).fullHtml.includes("Cash purchase · Bill 1234 · Al Noor Trading"));
});

test("Fix 833: light statement with horizontal rules, repeating headers and separate signature lines", () => {
  const html = pack([e({})]).fullHtml;
  assert.match(html, /\.pc-report table th,\.pc-report table td\{border:0;border-bottom:/);
  assert.match(html, /\.pc-report table thead\{display:table-header-group/);
  assert.match(html, /\.pc-report \.rp-bar\{display:none\}/);
  assert.match(html, /td:before\{content:"";display:block;border-top:/);
  assert.match(html, /<table class="pc-main"><thead>/);
});

test("Fix 833: statement details, balance summary, total and closing line", () => {
  const html = pack([e({})], "JV-77").fullHtml;
  assert.match(html, /<h1>Petty cash statement<\/h1><strong>December 2026<\/strong>/);
  for (const [label, value] of [["Cash holder", "Omar K"], ["Period", "01/12/2026 to 31/12/2026"], ["Currency", "AED"], ["Status", "Posted JV-77"]]) {
    assert.ok(html.includes(`<dt>${label}</dt><dd>${value}</dd>`));
  }
  assert.match(html, /<table class="pc-sum"><thead><tr><th>Brought forward<\/th><th>Received<\/th><th>Paid<\/th><th>Closing balance<\/th><\/tr><\/thead>/);
  assert.match(html, /Total for December 2026/);
  assert.match(html, /<tr class="carry"><td colspan="\d+">Closing balance carried forward to January 2027 \(AED\)<\/td>/);
  assert.match(html, /Balance brought forward from November 2026/);
});

test("Fix 826: the sheet reads the supplier of the linked purchase bill; the signature box is a ruled table", () => {
  const server = read("src/lib/server/petty-cash.ts");
  assert.match(server, /left join purchases pb on pb\.id = e\.purchase_id left join suppliers sup on sup\.id = pb\.supplier_id/);
  assert.match(server, /supplierName: supplierOf\(r\)/);
  const page = read("src/components/petty-cash.tsx");
  assert.match(page, /<section class="sjmr-rp" style="break-inside:avoid;margin-top:8mm"><table style="table-layout:fixed"><tr><th colspan="\$\{approvedBy\?4:3\}" style="text-align:left">Cash balance acknowledgement<\/th>/);
});
