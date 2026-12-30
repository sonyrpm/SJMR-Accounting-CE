import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { expenseCheck, lineState, padCalc, padPress, padResult, padStart, splitCheck } from "./phone-lines.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const typed = (keys: string[]) => keys.reduce((t, k) => padPress(t, k), "");

test("Fix 821: the amount pad types sums like the amount box", () => {
  assert.equal(typed(["1", "8", "5", "+", "1", "5"]), "185+15");
  assert.deepEqual(padResult("185+15"), { ok: true, value: 200 });
  assert.equal(typed(["+", "5"]), "5", "a sign cannot start the sum");
  assert.equal(typed(["5", "+", "*", "2"]), "5*2", "a second sign replaces the first");
  assert.equal(typed([".", "5"]), "0.5");
  assert.equal(typed(["1", ".", "2", ".", "5"]), "1.25", "one point per number");
  assert.equal(typed(["1", ".", "2", "5", "9"]), "1.25", "2 decimals");
  assert.equal(typed(["0", "7"]), "7", "no leading zero");
  assert.equal(padPress("12+", "back"), "12");
  assert.deepEqual(padResult(""), { ok: true, value: 0 });
  assert.equal(padResult("10+").ok, false, "an unfinished sum cannot be saved");
  assert.equal(padResult("10/0").ok, false);
  assert.equal(padResult("5-9").ok, false, "no negative amount");
  assert.equal(padCalc("185+15"), "185+15");
  assert.equal(padCalc("200"), "", "a plain number keeps no sum");
  assert.equal(padStart(200, "185+15"), "185+15", "the pad reopens with the sum typed before");
  assert.equal(padStart(46, ""), "46");
  assert.equal(padStart(0, ""), "");
});

test("Fix 821: line states and why Done is off", () => {
  assert.equal(lineState({ code: "11001", amount: 200 }), "filled");
  assert.equal(lineState({ code: "", amount: 16 }), "noAccount");
  assert.equal(lineState({ code: "11018", amount: 0 }), "unused", "group line left at 0.00");
  assert.equal(lineState({ code: "", amount: 0 }), "blank");
  const lines = [{ code: "11001", amount: 200 }, { code: "11012", amount: 46 }, { code: "11018", amount: 0 }];
  assert.deepEqual(splitCheck(lines, 261), { kind: "short", amount: 15 });
  assert.deepEqual(splitCheck(lines, 230), { kind: "over", amount: 16 });
  assert.deepEqual(splitCheck(lines, 246), { kind: "ok", count: 2, sum: 246 });
  assert.deepEqual(splitCheck(lines, 0), { kind: "ok", count: 2, sum: 246 }, "with no amount paid the lines total becomes the amount");
  assert.deepEqual(splitCheck([{ code: "11018", amount: 0 }], 0), { kind: "none" });
  assert.deepEqual(splitCheck([...lines, { code: "", amount: 5 }], 0), { kind: "account", line: 4 });
  const isExpense = (c: string) => c === "11001" || c === "11018";
  assert.deepEqual(expenseCheck([], isExpense, true), { kind: "none" });
  assert.deepEqual(expenseCheck([{ code: "11001", amount: 5, included: false }], isExpense, true), { kind: "none" });
  assert.deepEqual(expenseCheck([{ code: "11001", amount: 5, included: true }, { code: "", amount: 5, included: true }], isExpense, true), { kind: "account", line: 2 });
  assert.deepEqual(expenseCheck([{ code: "11001", amount: 0, included: true }], isExpense, true), { kind: "amount", line: 1 });
  assert.deepEqual(expenseCheck([{ code: "11001", amount: 5, included: true }], isExpense, false), { kind: "paid" });
});

test("Fix 821: phone Split by expense and Expense entry use the line cards and the amount pad", () => {
  const petty = read("src/components/petty-cash.tsx"), expense = read("src/components/expense-entry.tsx"), cards = read("src/components/phone-lines.tsx");
  const split = petty.slice(petty.indexOf("function SplitDialog"), petty.indexOf("function PostDialog"));
  const phoneSplit = split.slice(split.indexOf("if (phone) {"), split.indexOf("Fix 822: PC Split by expense"));
  for (const part of ["<LineCard", "<LineAmount", "<AmountPad", "data-split-unused", "Not used yet", "data-split-reason", "{topBar(false)}"]) assert.ok(phoneSplit.includes(part), part);
  for (const part of ["Lines total", "This becomes the amount paid", "Left to split", "Receipt total to check"]) assert.ok(split.includes(part), part);
  assert.doesNotMatch(phoneSplit, /CalculatorAmount/, "no typed amount box on the phone split");
  const pc = split.slice(split.indexOf("Fix 822: PC Split by expense"));
  assert.match(pc, /CalculatorAmount label=\{`Split amount \$\{i \+ 1\}`\}/, "the PC split keeps its amount boxes");
  assert.doesNotMatch(pc, /phone/, "the PC split has no phone parts left");
  assert.match(expense, /\{phone \? <div className="space-y-2" data-expense-cards="">/);
  assert.match(expense, /<LineAmount label=\{`Expense amount \$\{i \+ 1\}`\}/);
  assert.match(expense, /data-expense-reason/);
  assert.match(expense, /amount > 0 \? \{ amount, included: true \} : \{ amount \}/, "an amount ticks the line on the phone");
  assert.match(cards, /title=\{`Amount for \$\{title\}`\}/, "the pad names the expense");
  assert.match(cards, /Put the \{num\(rest\)\} left here/);
});
