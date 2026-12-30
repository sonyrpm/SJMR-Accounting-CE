// Fix 661: a visible New button on the main form of every document screen.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("the button asks before discarding, then loads the blank form", () => {
  const s = read("src/components/new-doc-button.tsx");
  assert.match(s, /askDiscard\("leave"\)/);
  assert.match(s, /window\.location\.assign\(to\)/);
  assert.match(s, /skipNextUnloadPrompt\(\)/);
});

test("every document form has it in its main toolbar", () => {
  assert.match(read("src/components/invoice-form.tsx"), /<NewDocButton to=\{newTo\} \/>/);
  assert.doesNotMatch(read("src/components/invoice-form.tsx"), /href=\{newTo\}/);
  assert.match(read("src/components/purchase-form.tsx"), /NewDocButton to=\{kind === "bill" \? "\/purchases\/new" : "\/purchase-orders\/new"\}/);
  assert.match(read("src/components/money-doc-frame.tsx"), /newTo \? <NewDocButton to=\{newTo\} \/>/);
  for (const [f, to] of [["receipts/new", "/receipts/new"], ["receipts/$id", "/receipts/new"], ["vendor-payments/new", "/vendor-payments/new"], ["vendor-payments/$id", "/vendor-payments/new"]]) {
    assert.match(read(`src/routes/_authed/${f}.tsx`), new RegExp(`newTo="${to}"`), f);
  }
  assert.match(read("src/routes/_authed/credit-notes/new.tsx"), /<NewDocButton to="\/credit-notes\/new"/);
});
