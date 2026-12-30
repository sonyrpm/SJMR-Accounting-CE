import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const petty = read("src/components/petty-cash.tsx");
const form = petty.slice(petty.indexOf("function EntryForm"), petty.indexOf("function PersonDialog"));
const pcForm = form.slice(form.indexOf("Fix 822: PC New entry"));
const split = petty.slice(petty.indexOf("function SplitDialog"), petty.indexOf("function PostDialog"));
const pcSplit = split.slice(split.indexOf("Fix 822: PC Split by expense"));

test("Fix 822: PC New entry is one type switch and four numbered steps", () => {
  assert.match(pcForm, /role="group" aria-label="Entry type"/);
  const steps = ["step(1,", "step(2, \"What and how much\")", "step(3, \"When\")", "step(4, \"How it is recorded\")"].map((x) => pcForm.indexOf(x));
  assert.ok(steps.every((at, i) => at > 0 && (i === 0 || at > steps[i - 1])), "account, then what and how much, then when, then how it is recorded");
  assert.ok(pcForm.indexOf('aria-label="Description"') < pcForm.indexOf('label="Amount"'), "the description and the amount share one row, amount on the right");
  assert.match(pcForm, /\[&_input\]:border-primary \[&_input\]:bg-primary\/10/, "the amount is the tinted box");
  assert.doesNotMatch(pcForm, /aria-label="Calculation"/, "no separate Calculation box on the PC");
  assert.match(pcForm, /data-petty-calc-line/, "the typed sum shows under the amount");
});

test("Fix 822: how it is recorded is one choice, and a split shows as a small table", () => {
  assert.match(pcForm, /role="radiogroup" aria-label="How it is recorded"/);
  for (const v of ['option("normal"', 'option("bill", "Entered as a purchase bill', 'option("else", "Already posted elsewhere']) assert.ok(pcForm.includes(v), v);
  assert.match(pcForm, /purchaseBill: value === "bill"/);
  assert.match(pcForm, /excluded: value === "else" \? d\.excluded : ""/, "leaving Already posted clears its reference");
  assert.doesNotMatch(petty, /Already posted elsewhere · enter a reference/, "the old separate field is gone");
  assert.match(pcForm, /data-petty-split-summary/);
  assert.match(pcForm, /Change split/);
});

test("Fix 822: PC Split by expense is one row per line with the top bar and Not used yet; footers say why", () => {
  assert.match(split, /const topBar = \(big: boolean\)/);
  assert.match(pcSplit, /\{topBar\(true\)\}/);
  assert.match(pcSplit, /data-split-unused/);
  assert.match(pcSplit, /<LineNumber n=\{i \+ 1\}/);
  assert.match(pcSplit, /data-split-reason/);
  assert.match(pcSplit, /Put the rest in line \$\{i \+ 1\}/);
  assert.match(split, /setUnusedKeys\(\(u\) => new Set\(\[\.\.\.u, \.\.\.added/, "lines from a group at 0.00 go under Not used yet");
  assert.match(petty, /\{!phone && <p className="mr-auto min-w-0 text-sm" data-petty-savebar="">\{missing \? <b className="text-warn" data-petty-why="">/, "the PC entry footer says why Save is off");
});
