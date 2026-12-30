import assert from "node:assert/strict";
import test from "node:test";
import { amountFromTicks, discountCapMessage, isTypedAmount, refitLines } from "./draft-amount.ts";
import { partyAdvanceWarning } from "./party-overpay.ts";
import { linkPaidEffect, unexplainedSettlement } from "./settlement-link.ts";
import { groupDueReport, type DueDoc } from "./due-report.ts";

const line = (id: string, amount: number) => ({ id, amount });

test("no typed amount: the ticks add the amount up, less the discount", () => {
  assert.equal(amountFromTicks([line("a", 100)], 0), 100);
  assert.equal(amountFromTicks([line("a", 100), line("b", 250)], 0), 350);
  assert.equal(amountFromTicks([line("a", 100), line("b", 80)], 0), 180);
  assert.equal(amountFromTicks([], 0), 0);
  assert.equal(amountFromTicks([], 50), 0);
  assert.equal(amountFromTicks([line("a", 1000)], 50), 950);
  assert.ok(discountCapMessage([line("a", 100)], 120));
});

test("Fix 864: only an amount above zero counts as typed", () => {
  for (const raw of ["2000", "0.5", 12]) assert.equal(isTypedAmount(raw), true);
  for (const raw of ["", "0", "0.00", "-5", undefined, "x"]) assert.equal(isTypedAmount(raw), false);
});

test("Fix 864: a discount on a typed amount pays the ticked documents too, and is taken back when it goes", () => {
  const rooms = new Map([["a", 500], ["b", 1500]]);
  // 1,950 typed for 2,000: the discount of 50 closes the document that got only a part, digit by digit
  const part = [line("a", 500), line("b", 1450)], five = refitLines(part, rooms, 1950, 1955), fifty = refitLines(five, rooms, 1955, 2000);
  assert.deepEqual(five, [line("a", 500), line("b", 1455)]);
  assert.deepEqual(fifty, [line("a", 500), line("b", 1500)]);
  assert.deepEqual(refitLines(fifty, rooms, 2000, 1950), part);
  // money left over stays an advance
  assert.equal(refitLines([line("a", 300)], rooms, 2000, 2010).length, 1);
  assert.deepEqual(refitLines([line("a", 300)], rooms, 2000, 2010), [line("a", 300)]);
  assert.deepEqual(refitLines(fifty, rooms, 2000, 2100), fifty, "never more than what is outstanding");
  assert.deepEqual(refitLines([line("a", 500), line("b", 20)], rooms, 520, 490), [line("a", 490)], "taken back from the last one first");
  assert.deepEqual(refitLines([], rooms, 0, 50), []);
  assert.deepEqual(refitLines([line("a", 0.1)], new Map([["a", 0.3]]), 0.1, 0.3), [line("a", 0.3)]);
});

test("overpayment warning uses the party reduction, not the allocation rows", () => {
  const over = partyAdvanceWarning({ side: "customer", partyName: "Ada", currentDue: 1000, cash: 1200, discount: 0 });
  assert.equal(over?.advance, 200);
  const exact = partyAdvanceWarning({ side: "customer", partyName: "Ada", currentDue: 1000, cash: 1000, discount: 0 });
  assert.equal(exact, null);
  const withDiscount = partyAdvanceWarning({ side: "customer", partyName: "Ada", currentDue: 1000, cash: 980, discount: 30 });
  assert.equal(withDiscount?.advance, 10);
  const unchanged = partyAdvanceWarning({ side: "customer", partyName: "Ada", currentDue: -50, cash: 200, discount: 0, previousEffect: 200 });
  assert.equal(unchanged, null);
  const supplier = partyAdvanceWarning({ side: "supplier", partyName: "Bolt", currentDue: 500, cash: 650, discount: 0 });
  assert.equal(supplier?.advance, 150);
});

test("imported settlement is not applied twice unless the user says so", () => {
  assert.equal(unexplainedSettlement({ paid: 400, credit: 0, appliedEffects: 0, explainedLinks: 0 }), 400);
  const blocked = linkPaidEffect({ nextAmount: 400, unexplained: 400, decision: "" });
  assert.ok("error" in blocked);
  const explain = linkPaidEffect({ nextAmount: 400, unexplained: 400, decision: "explain" });
  assert.deepEqual(explain, { paidEffect: 0 });
  const apply = linkPaidEffect({ nextAmount: 400, unexplained: 0, decision: "" });
  assert.deepEqual(apply, { paidEffect: 400 });
});

test("due invoices group outstanding documents and skip settled and over-settled rows", () => {
  const docs: DueDoc[] = [
    doc("a1", "A", "INV-1", "2026-01-01", 1000, 0, 0, 1000),
    doc("a2", "A", "INV-2", "2026-02-01", 500, 300, 0, 200),
    doc("a3", "A", "INV-3", "2026-03-01", 400, 400, 0, 0),
    doc("b1", "B", "INV-4", "2026-01-05", 600, 0, 0, 600),
    doc("x", "A", "INV-9", "2026-01-01", 100, 200, 0, -100),
  ];
  const report = groupDueReport(docs, {}, "2026-10-04 12:00");
  assert.equal(report.documentCount, 3);
  assert.equal(report.outstanding, 1800);
  assert.equal(report.partyCount, 2);
  assert.equal(report.discrepancyCount, 1);
  assert.equal(report.historical, false);
  assert.equal(report.groups[0].partyName, "A");
  assert.equal(report.groups[0].outstanding, 1200);
});

function doc(id: string, party: string, number: string, date: string, total: number, paid: number, credit: number, outstanding: number): DueDoc {
  return {
    id, partyId: party, partyCode: party, partyName: party, number, numberMissing: false, date, dueDate: null,
    total, paid, credit, outstanding, status: "ISSUED",
  };
}
