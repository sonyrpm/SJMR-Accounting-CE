// Fix 863: compact Receipt and Payment screens: the "Oldest first" rule, the age, and that a saved voucher cannot be saved twice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { allocationTotal, daysSince, fillOldest, unallocatedRemainder } from "@/lib/allocations";

const src = (p: string) => readFileSync(p, "utf8");
const docs = [{ id: "c", date: "2026-12-05", no: "2026/0011", room: 504.5 }, { id: "a", date: "2026-09-11", no: "2026/0002", room: 917.5 }, { id: "b", date: "2026-10-12", no: "2026/0007", room: 1218 }];

test("oldest first: the oldest is paid in full, the last one gets a part, the rest nothing", () => {
  assert.deepEqual(fillOldest(docs, 2000), [{ id: "a", amount: 917.5 }, { id: "b", amount: 1082.5 }]);
  assert.deepEqual(fillOldest(docs, 0), []); assert.deepEqual(fillOldest(docs, -5), []); assert.deepEqual(fillOldest([], 100), []);
  assert.deepEqual(fillOldest(docs, 5000).map((l) => l.id), ["a", "b", "c"]); assert.equal(allocationTotal(fillOldest(docs, 5000)), 2640);
  assert.deepEqual(fillOldest([{ id: "y", date: "2026-01-01", no: "10", room: 5 }, { id: "x", date: "2026-01-01", no: "9", room: 5 }], 7), [{ id: "x", amount: 5 }, { id: "y", amount: 2 }]);
  assert.deepEqual(fillOldest([{ id: "p", date: "2026-01-01", no: "1", room: 0.1 }, { id: "q", date: "2026-01-02", no: "2", room: 0.2 }], 0.3), [{ id: "p", amount: 0.1 }, { id: "q", amount: 0.2 }], "no rounding left-over");
});

test("the typed amount is kept: what the documents do not take is the advance, a discount pays documents too", () => {
  for (const [cash, discount] of [[2000, 0], [5000, 0], [900, 17.5], [2640, 0]] as const) {
    const total = allocationTotal(fillOldest(docs, cash + discount));
    assert.equal(Math.round((total + unallocatedRemainder(total, cash, discount) - discount) * 100) / 100, cash, `${cash} / ${discount}`);
  }
});

test("age in whole days", () => {
  assert.equal(daysSince("2026-09-11", "2026-12-22"), 102); assert.equal(daysSince("2026-12-22", "2026-12-22"), 0); assert.equal(daysSince("2026-12-30", "2026-12-22"), 0); assert.equal(daysSince("", "2026-12-22"), 0);
});

test("a saved receipt or payment is never saved a second time from the same screen", () => {
  for (const [file, fn] of [["receipts/new", "save"], ["vendor-payments/new", "pay"]]) {
    const page = src(`src/routes/_authed/${file}.tsx`);
    assert.match(page, new RegExp(`const ${fn} = async \\(print = false\\) => \\{\\s*//[^\\n]*\\n\\s*if \\(savingRef\\.current \\|\\| savedId \\|\\|`), file);
    assert.match(page, /const blocked = [^\n]*Boolean\(savedId\)/); assert.match(page, /locked=\{Boolean\(savedId\)\}/); assert.match(page, /typed=\{typed\}/);
    assert.doesNotMatch(page, /listAccounts/, "the account balance is read by code, not by a part of the name");
  }
  assert.equal(src("src/components/money-doc-frame.tsx").match(/<fieldset disabled=\{locked\}/g)?.length, 3, "PC, phone and classic");
});
