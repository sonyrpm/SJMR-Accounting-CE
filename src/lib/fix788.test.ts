import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildSheet, checkEntry, cleanCalc, combinedCalc, expenseSummary, type PettyEntry } from "./petty-cash.ts";
import { pettyExpensePack } from "./list-packs.ts";
// Fix 788: Petty cash screen redesign. The calculator rule, the split rule and the wiring are pinned here.
const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 788: the amount box keeps half a sum while typing (no reset to 0), and zero split lines are left out", () => {
  const screen = read("src/components/petty-cash.tsx");
  assert.match(screen, /function setAmount\(a: number\)/);
  assert.doesNotMatch(screen, /Number\.isFinite\(a\) && a > 0\) return/, "a half-typed sum must not be turned into 0");
  assert.match(screen, /const filled = lines\.filter\(\(l\) => Number\.isNaN\(l\.amount\) \|\| l\.amount > 0\)/);
  assert.match(screen, /onDone\(filled\.map/);
  assert.match(screen, /Put the rest in line/);
  assert.match(screen, /Create "Petty Cash" account/);
  assert.match(screen, /data-petty-entry/);
});

test("Fix 788: the Petty cash account action is wired and listed", () => {
  assert.match(read("desktop/server-fns-manifest.mjs"), /"petty-cash\.createPettyAccount"/);
  assert.match(read("src/lib/server/petty-cash.ts"), /name: "petty-cash\.createPettyAccount"/);
  const calc = read("src/components/calculator-amount.tsx");
  assert.match(calc, /data-calc-preview/);
  assert.match(calc, /onNext/);
});

test("Fix 789 (with 788): the Calculation of a split lists the sums of every expense line", () => {
  assert.equal(combinedCalc([{ amount: 6, calc: "1+2+3" }, { amount: 4 }, { amount: 5 }, { amount: 6 }, { amount: 7 }, { amount: 8 }, { amount: 9 }]), "1+2+3+4+5+6+7+8+9");
  assert.equal(combinedCalc([{ amount: 29 }]), "", "one plain amount is not a calculation");
  assert.equal(combinedCalc([{ amount: 30, calc: "10+10+10" }]), "10+10+10");
  assert.equal(combinedCalc([{ amount: 20 }, { amount: 9 }]), "20+9");
  assert.equal(combinedCalc([{ amount: 6, calc: "2*3" }, { amount: 4 }]), "(2*3)+4", "× and ÷ go in brackets for the left-to-right calculator");
  assert.equal(cleanCalc("(2*3)+4"), "(2*3)+4", "the server keeps the combined text");
});

const person = { id: "p1", name: "Ahmed K.", opening: 0, openingDate: "", active: true };
const ent = (o: Partial<PettyEntry>): PettyEntry => ({ id: "e", personId: "p1", date: "2026-12-17", time: "", kind: "PAID", description: "", calc: "", amount: 0, lines: [], fromAccount: "", voucherId: "", jvNo: "", cohSentAt: "", postId: "", ...o });

test("Fix 789: entries of one day follow their recorded time, so the newest is the last row", () => {
  const rows = buildSheet(person, [ent({ id: "z", time: "16:30", kind: "RECEIVED", amount: 500 }), ent({ id: "a", time: "09:10", kind: "PAID", amount: 100, lines: [{ code: "1", amount: 100 }] }), ent({ id: "m", time: "12:00", kind: "PAID", amount: 50, lines: [{ code: "1", amount: 50 }] })], "2026-12").rows;
  assert.deepEqual(rows.map((r) => r.id), ["a", "m", "z"]);
  assert.deepEqual(rows.map((r) => r.balance), [-100, -150, 350], "balances run in that order");
  assert.equal(checkEntry({ personId: "p1", date: "2026-12-17", time: "14:05", kind: "PAID", description: "", amount: 5, lines: [{ code: "1", amount: 5 }] }, new Set(["1"])).ok, true);
  const bad = checkEntry({ personId: "p1", date: "2026-12-17", time: "25:99", kind: "PAID", description: "", amount: 5, lines: [{ code: "1", amount: 5 }] }, new Set(["1"]));
  assert.ok(bad.ok && bad.value.time === "", "a wrong time is dropped, the server then uses its own clock");
});

test("Fix 789: the month of one person, expense by expense", () => {
  const sum = expenseSummary([
    { kind: "PAID", lines: [{ code: "P", amount: 40 }, { code: "F", amount: 10 }] }, { kind: "PAID", lines: [{ code: "P", amount: 10 }] },
    { kind: "RECEIVED", lines: [] }, { kind: "PAID", lines: [{ code: "T", amount: 40 }] },
  ], (c) => ({ P: "Petrol", F: "Food", T: "Taxi" }[c] || c));
  assert.deepEqual(sum.rows.map((r) => [r.name, r.entries, r.amount, r.share]), [["Petrol", 2, 50, 50], ["Taxi", 1, 40, 40], ["Food", 1, 10, 10]]);
  assert.equal(sum.total, 100);
  const pack = pettyExpensePack({ personName: "Ahmed K.", month: "2026-12", monthLabel: "December 2026", received: 500, paid: 100, closing: 400, rows: sum.rows }, { currency: "AED", company: { company_name: "Test Co" } });
  assert.match(pack.fullHtml, /Petrol/); assert.match(pack.fullHtml, /Total spent/);
});

test("petty cash hands whole-month and date-range reviews to the Journals screen", () => {
  const screen = read("src/components/petty-cash.tsx");
  assert.doesNotMatch(screen, /postPettyMonth/);
  assert.match(screen, /stashJvPrefill\(\{ date: p\.date, refNo: p\.refNo \?\? `PETTY-\$\{month\}`/);
  assert.match(screen, /Open in Journals/);
  const prefill = read("src/lib/jv-prefill.ts");
  assert.match(prefill, /sjmr-jv-prefill-shared/);
  assert.match(read("src/lib/server/petty-cash.ts"), /ref_no = \$1 and \$\{LIVE_VOUCHER_SQL\}/);
});
