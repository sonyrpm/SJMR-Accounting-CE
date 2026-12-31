import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { asLayout, INVOICE_LAYOUTS, isNewCw, layoutAllowed, layoutForBooks, layoutNativeCols, newcwVariant, totalsRowFlags } from "./invoice-theme.ts";
import { newCwFootMm } from "./print-paginate.ts";
import { parseLayoutProfiles } from "./invoice-layout-profiles.ts";
import { parseCustomLayouts } from "./invoice-custom-layouts.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const ids = INVOICE_LAYOUTS.map((l) => l.id as string);

test("Trade Compact / Detail / Split take the place of Classic, Compact and Modern in the UAE list", () => {
  for (const gone of ["classic", "compact", "modern"]) assert.equal(ids.includes(gone), false, gone);
  for (const id of ["newcw", "newcw2", "newcw3", "newcw4"]) assert.ok(ids.includes(id), id);
  // same place in the list, Trade itself is untouched
  assert.ok(ids.indexOf("newcw2") === ids.indexOf("newcw") + 2 && ids.indexOf("newcw4") === ids.indexOf("newcw2") + 2);
  assert.equal(INVOICE_LAYOUTS.find((l) => l.id === "newcw")?.label, "Trade");
  assert.deepEqual(["newcw2", "newcw3", "newcw4"].map((id) => INVOICE_LAYOUTS.find((l) => l.id === id)?.label), ["Trade Compact", "Trade Detail", "Trade Split"]);
  for (const id of ["newcw2", "newcw3", "newcw4"]) {
    assert.equal(layoutAllowed(id, false), true, "UAE books offer it");
    assert.equal(layoutAllowed(id, true), false, "India books do not");
    assert.equal(layoutForBooks(id as never, true), "gst-sample1");
  }
});

test("a company that had Classic, Compact or Modern now prints with the new layout", () => {
  assert.equal(asLayout("classic"), "newcw2");
  assert.equal(asLayout("compact"), "newcw3");
  assert.equal(asLayout("modern"), "newcw4");
  assert.equal(asLayout("newcw3"), "newcw3");
  assert.equal(asLayout("nonsense"), "tally");
  assert.equal(asLayout("uae"), "zoho");
  assert.doesNotMatch(read("src/lib/books-repair.ts"), /in \('', 'classic'\)/, "the repair must not turn classic into tally any more");
});

test("the four Trade layouts share one set of rules", () => {
  assert.deepEqual(["newcw", "newcw2", "newcw3", "newcw4", "tally", "zoho", "gst-tally"].map(isNewCw), [true, true, true, true, false, false, false]);
  assert.deepEqual(["newcw", "newcw2", "newcw3", "newcw4", "tally"].map(newcwVariant), [1, 2, 3, 4, 0]);
  for (const id of ["newcw", "newcw2", "newcw3", "newcw4"]) assert.equal(layoutNativeCols(id as never).totalAmount, true, "GROSS column like Trade");
});

test("compact totals: Subtotal and Discount rows only when the invoice has a discount", () => {
  // Trade itself is not changed
  assert.deepEqual(totalsRowFlags("newcw", true, true, 0), { subtotal: true, discount: true });
  for (const id of ["newcw2", "newcw3", "newcw4"]) {
    assert.deepEqual(totalsRowFlags(id, true, true, 0), { subtotal: false, discount: false }, id);
    assert.deepEqual(totalsRowFlags(id, true, true, 25), { subtotal: true, discount: true }, id);
    assert.deepEqual(totalsRowFlags(id, false, true, 25), { subtotal: false, discount: true }, "the Subtotal tick is still respected");
    assert.deepEqual(totalsRowFlags(id, true, false, 25), { subtotal: true, discount: false }, "the Discount setting is still respected");
  }
});

test("page planner: every layout has its own foot estimate, and a field that is not ticked gives its space back", () => {
  const base = { itemFontPt: 10, totalsFontPt: 11, totalsRows: 3, wordsChars: 52, termsChars: 10, bankLines: 5 };
  const last = (variant: number, extra: Partial<typeof base> = {}) => newCwFootMm({ ...base, ...extra, variant }).last;
  assert.equal(newCwFootMm(base).last, last(1), "no variant = Trade as before");
  assert.ok(last(4) < last(2) && last(4) < last(1), "terms and bank side by side is the shortest foot");
  assert.ok(last(3) > last(4), "Trade Detail stacks terms and bank in one column");
  for (const v of [1, 2, 3, 4]) {
    assert.ok(last(v, { bankLines: 0 }) < last(v) - 15, `variant ${v}: no bank details, less height`);
    assert.ok(last(v, { bankLines: 8 }) > last(v), `variant ${v}: more bank lines, more height`);
    assert.ok(last(v, { totalsRows: 5 }) >= last(v), `variant ${v}: more totals rows never shrink the foot`);
  }
  // Trade Compact: a long payment terms line under the totals needs more height
  assert.ok(last(2, { termsChars: 150 }) > last(2) + 5);
  // Trade Detail: long words get their own full-width row
  assert.ok(last(3, { wordsChars: 200 }) > last(3));
  // nothing ticked: only the totals and the signature remain
  for (const v of [2, 3, 4]) assert.ok(last(v, { wordsChars: 0, termsChars: 0, bankLines: 0 }) < 70, `variant ${v}`);
});

test("wiring: foot drawing, voucher rule, styles", () => {
  const sheet = read("src/components/print-sheet.tsx");
  assert.match(sheet, /const cwv = voucher \? 1 : newcwVariant\(layout\)/);
  assert.match(sheet, /newcw-words-row/);
  assert.match(sheet, /newcw-terms-line/);
  assert.match(sheet, /newcw-pair/);
  assert.match(sheet, /newcw && layout !== "newcw" \? " layout-newcw"/);
  assert.match(sheet, /variant: cwv/);
  assert.match(sheet, /totalsRowFlags\(layout/);
  const css = read("src/styles.css");
  for (const cls of ["newcw-pair", "newcw-pair-box", "newcw-terms-line", "newcw-words-row", "newcw-foot-stack", "newcw-foot-bank"]) {
    const lines = css.split("\n").filter((l) => l.includes(`.${cls}`));
    assert.ok(lines.length > 0, cls);
    for (const l of lines) assert.match(l, /layout-newcw/, `${cls} rule is scoped to the Trade layouts`);
  }
  assert.match(read("src/lib/print-paginate.ts"), /newcw2: 10, newcw3: 10, newcw4: 10/);
});

test("settings saved for the replaced layouts are kept", () => {
  const profiles = parseLayoutProfiles(JSON.stringify({ classic: { invoice_accent: "#111111" }, modern: { invoice_accent: "#222222" }, newcw4: { invoice_accent: "#333333" }, tally: { invoice_accent: "#444444" } }));
  assert.equal(profiles.newcw2?.invoice_accent, "#111111", "classic -> Trade Compact");
  assert.equal(profiles.newcw4?.invoice_accent, "#333333", "Trade Split already has its own: it wins");
  assert.equal((profiles as Record<string, unknown>).classic, undefined);
  assert.equal(profiles.tally?.invoice_accent, "#444444");
  const customs = parseCustomLayouts(JSON.stringify([{ id: "c1", name: "My old one", base: "compact", profile: { invoice_accent: "#555555" } }]));
  assert.equal(customs.length, 1, "an added layout based on Compact is not lost");
  assert.equal(customs[0].base, "newcw3");
});
