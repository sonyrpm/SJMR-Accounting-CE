// Fix 787: petty cash rules (pure) and the report column that can be left out.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { balanceAt, buildSheet, checkEntry, cleanCalc, entryCalcText, gatherMonth, monthEnd, monthLabel, type PettyEntry, type PettyPerson } from "./petty-cash.ts";
import { pettyCashPack } from "./list-packs.ts";
import { activeReportDesign } from "./report-design.ts";

const person: PettyPerson = { id: "p1", name: "Ahmed K.", opening: 33.75, openingDate: "", active: true };
const e = (o: Partial<PettyEntry>): PettyEntry => ({ id: "e", personId: "p1", date: "2026-12-01", time: "", kind: "PAID", description: "", calc: "", amount: 0, lines: [], fromAccount: "", voucherId: "", jvNo: "", cohSentAt: "", postId: "", ...o });
const read = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");

test("the sums text keeps only calculator signs; a plain number is not a calculation", () => {
  assert.equal(cleanCalc("10 + 10 + 10"), "10+10+10");
  assert.equal(cleanCalc("120×2−5"), "120×2−5");
  assert.equal(cleanCalc("50"), "");
  assert.equal(cleanCalc("<b>5</b>"), "");
  assert.equal(cleanCalc("1".repeat(201)), "");
  assert.equal(entryCalcText(e({ kind: "PAID", lines: [{ code: "a", amount: 200 }, { code: "b", amount: 61 }] })), "200+61");
  assert.equal(entryCalcText(e({ calc: "12.5+18+18", lines: [{ code: "a", amount: 48.5 }] })), "12.5+18+18");
});

test("a sheet carries the balance forward, runs the balance, and a negative balance is allowed", () => {
  const entries = [
    e({ id: "a", date: "2026-11-20", kind: "RECEIVED", amount: 100, fromAccount: "1001" }),
    e({ id: "b", date: "2026-12-01", kind: "RECEIVED", amount: 350, fromAccount: "1001" }),
    e({ id: "c", date: "2026-12-03", kind: "PAID", amount: 165, calc: "120+45", lines: [{ code: "6001", amount: 165 }] }),
    e({ id: "d", date: "2026-12-10", kind: "PAID", amount: 400, lines: [{ code: "6002", amount: 400 }] }),
    e({ id: "x", personId: "other", date: "2026-12-05", kind: "PAID", amount: 999, lines: [{ code: "6001", amount: 999 }] }),
  ];
  const s = buildSheet(person, entries, "2026-12", (c) => `N${c}`, (c) => `A${c}`);
  assert.equal(s.carried, 133.75);
  assert.deepEqual(s.rows.map((r) => r.balance), [483.75, 318.75, -81.25]);
  assert.equal(s.rows[0].expenseLabel, "From A1001");
  assert.equal(s.rows[1].calcText, "120+45");
  assert.equal(s.closing, -81.25);
  assert.equal(balanceAt(person, entries.filter((x) => x.personId === "p1"), "2026-11-30"), 133.75);
});

test("an entry is checked before it is stored", () => {
  const expenses = new Set(["6001", "6002"]), cash = new Set(["1001"]);
  const good = checkEntry({ personId: "p1", date: "2026-12-01", kind: "PAID", description: " Diesel ", amount: 30, calc: "10+10+10", lines: [{ code: "6001", amount: 30 }] }, expenses, cash);
  assert.ok(good.ok && good.value.description === "Diesel" && good.value.calc === "10+10+10");
  const bad = (i: Parameters<typeof checkEntry>[0]) => { const r = checkEntry(i, expenses, cash); assert.equal(r.ok, false); return r.ok ? "" : r.error; };
  assert.match(bad({ personId: "p", date: "bad", kind: "PAID", description: "", amount: 1 }), /date/);
  assert.match(bad({ personId: "p", date: "2026-12-01", kind: "PAID", description: "", amount: 0, lines: [] }), /above zero/);
  assert.match(bad({ personId: "p", date: "2026-12-01", kind: "PAID", description: "", amount: 5, lines: [] }), /expense/);
  assert.match(bad({ personId: "p", date: "2026-12-01", kind: "PAID", description: "", amount: 5, lines: [{ code: "6001", amount: 3 }] }), /add up to 3.00, not 5.00/);
  assert.match(bad({ personId: "p", date: "2026-12-01", kind: "RECEIVED", description: "", amount: 5 }), /cash or bank/);
  const rec = checkEntry({ personId: "p", date: "2026-12-01", kind: "RECEIVED", description: "", amount: 5, from: "1001" }, expenses, cash);
  assert.ok(rec.ok && rec.value.from === "1001" && rec.value.lines.length === 0);
});

test("a month is gathered by expense and by person, only unposted Paid lines", () => {
  const entries = [
    e({ id: "1", personId: "p1", date: "2026-12-03", amount: 165, lines: [{ code: "6001", amount: 165 }] }),
    e({ id: "2", personId: "p1", date: "2026-12-10", amount: 261, lines: [{ code: "6002", amount: 200 }, { code: "6003", amount: 61 }] }),
    e({ id: "3", personId: "p2", date: "2026-12-11", amount: 40, lines: [{ code: "6001", amount: 40 }] }),
    e({ id: "4", personId: "p2", date: "2026-12-12", amount: 9, lines: [{ code: "6001", amount: 9 }], postId: "done" }),
    e({ id: "5", personId: "p1", date: "2026-12-12", kind: "RECEIVED", amount: 500 }),
    e({ id: "6", personId: "p1", date: "2027-01-02", amount: 7, lines: [{ code: "6001", amount: 7 }] }),
  ];
  const g = gatherMonth([{ id: "p1", name: "A" }, { id: "p2", name: "B" }, { id: "p3", name: "C" }], entries, "2026-12");
  assert.deepEqual(g.rows.map((r) => [r.code, r.total]), [["6001", 205], ["6002", 200], ["6003", 61]]);
  assert.equal(g.total, 466);
  assert.deepEqual(g.people.map((p) => p.id), ["p1", "p2"]);
  assert.equal(g.entries, 3);
  assert.equal(monthEnd("2026-02"), "2026-02-28");
  assert.equal(monthLabel("2026-12"), "December 2026");
});

test("the sheet's Print / PDF / Excel can leave the Calculation column out", () => {
  const sheet = { personName: "Ahmed K.", month: "2026-12", monthLabel: "December 2026", carried: 33.75, received: 350, paid: 165, closing: 218.75, rows: [{ date: "2026-12-03", description: "Taxi", calc: "120+45", expense: "Travel", received: 0, paid: 165, balance: 218.75 }] };
  const company = { company_name: "Test Co" };
  const design = activeReportDesign();
  const withCalc = pettyCashPack(sheet, { withCalc: true, currency: "AED", company, design });
  const without = pettyCashPack(sheet, { withCalc: false, currency: "AED", company, design });
  assert.ok(withCalc.fullHtml.includes("120+45") && withCalc.fullHtml.includes("Calculation"));
  assert.ok(!without.fullHtml.includes("120+45") && !without.fullHtml.includes("Calculation"));
  assert.ok(JSON.stringify(withCalc.sheets).includes("120+45"));
  assert.ok(!JSON.stringify(without.sheets).includes("120+45"));
});

test("wiring: the page, the calculator report and the handover rules are in the source", () => {
  const page = read("src/components/petty-cash.tsx");
  assert.match(page, /Petty cash account/);
  assert.match(page, /Calculation in print \/ Excel/);
  assert.match(page, /Also send to COH Excel/);
  assert.match(page, /kind: "petty"/);
  assert.match(page, /Employee/);
  const server = read("src/lib/server/petty-cash.ts");
  assert.match(server, /postHandover/);
  assert.match(server, /eraseVouchers/, "Fix 825: changes and Delete post erase fully");
  assert.match(server, /requireStaffModule\(sql, context\.userId, "journals", "add"\)/);
});

test("Fix 811: split lines keep an optional description; blank lines stay as before", () => {
  const codes = new Set(["6001", "6002"]);
  const r = checkEntry({ personId: "p1", date: "2026-12-01", kind: "PAID", description: "", amount: 30, lines: [{ code: "6001", amount: 10, note: "  Taxi   to site " }, { code: "6002", amount: 20, note: " " }] }, codes);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.value.lines, [{ code: "6001", amount: 10, calc: "", note: "Taxi to site" }, { code: "6002", amount: 20, calc: "" }]);
  const sheet = buildSheet(person, [e({ id: "a", amount: 30, lines: r.value.lines }), e({ id: "b", amount: 5, lines: [{ code: "6002", amount: 5 }] })], "2026-12", (c) => (c === "6001" ? "Travel" : "Fuel"));
  assert.equal(sheet.rows.find((x) => x.id === "a")!.expenseLabel, "Split (2) · Taxi to site");
  assert.equal(sheet.rows.find((x) => x.id === "b")!.expenseLabel, "Fuel");
});

test("Fix 811: Expense Entry opens a purchase bill only with a usable amount, date and payment account", async () => {
  const { expenseLineBill } = await import("./expense-entry.ts");
  const bill = expenseLineBill(new URLSearchParams({ expenseGross: "105", date: "2026-12-05", cash: "1002", desc: "Fuel", bill: "INV-9" }));
  assert.deepEqual(bill, { date: "2026-12-05", cashAccount: "1002", paymentMethod: "CASH", chargeType: "EXPENSE", supplierInvNo: "INV-9", pettyExpense: { gross: 105, description: "Fuel", source: "Expense entry" } });
  for (const bad of [{ expenseGross: "0", date: "2026-12-05", cash: "1002" }, { expenseGross: "10", date: "05-12-2026", cash: "1002" }, { expenseGross: "10", date: "2026-12-05", cash: "" }, {}]) {
    assert.equal(expenseLineBill(new URLSearchParams(bad as Record<string, string>)), null);
  }
  const route = read("src/routes/_authed/purchases/new.tsx");
  assert.match(route, /expenseLineBill\(params\)/);
});
