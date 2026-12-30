import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 823: Next line on the amount pad starts the next expense with its own amount", () => {
  assert.match(read("src/components/petty-cash.tsx"), /\{padLine && <AmountPad key=\{padLine\.key\}/, "split: a new pad for each line, so the last line's amount does not carry over");
  assert.match(read("src/components/expense-entry.tsx"), /\{phone && padLine && <AmountPad key=\{padLine\.id\}/, "Expense entry: the same");
});

test("Fix 823: on the phone Quick expense sits on the main Petty cash screen, not in the 3-dot menu", () => {
  const petty = read("src/components/petty-cash.tsx"), work = read("src/components/petty-workspace.tsx");
  assert.match(petty, /\{data && phone && quickGroups\.length > 0 && <div [^>]*role="group" aria-label="Quick expense" data-petty-quick-main="">/);
  assert.match(petty, /quick=\{quickExpense\} hideQuick=\{phone\}/);
  assert.match(work, /\{f\.quick && !hideQuick && quickGroups\.length > 0 && !locked && \(/, "the More panel copy is hidden on the phone");
  const main = petty.indexOf("data-petty-quick-main"), more = petty.indexOf('data-petty-more=""');
  assert.ok(main > 0 && more > 0 && main > more, "rendered with the sheet, after the More panel");
});

test("Fix 823: on the PC split, a second Enter moves down to the next amount", () => {
  const calc = read("src/components/calculator-amount.tsx"), petty = read("src/components/petty-cash.tsx");
  assert.match(calc, /current\?\.closest\("table, \[data-calc-rows\]"\)/, "a list of rows marked data-calc-rows moves down like a table");
  const pcSplit = petty.slice(petty.indexOf("Fix 822: PC Split by expense"), petty.indexOf("function PostDialog"));
  assert.match(pcSplit, /<div className="overflow-hidden rounded-lg border border-border bg-surface" data-calc-rows="">/);
});

test("Fix 823: a line given an amount leaves Not used yet, and the total is said once", () => {
  const petty = read("src/components/petty-cash.tsx");
  const pcSplit = petty.slice(petty.indexOf("Fix 822: PC Split by expense"), petty.indexOf("function PostDialog"));
  assert.match(pcSplit, /onBlur=\{\(\) => \{ if \(l\.amount > 0 && unusedKeys\.has\(l\.key\)\) setUnusedKeys/);
  assert.doesNotMatch(pcSplit, /add up to <b>/, "only the footer says what the lines add up to");
  assert.match(pcSplit, /data-split-reason/);
});
