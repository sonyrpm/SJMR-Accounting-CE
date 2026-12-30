// Fix 940: Modern Lines (saved as "banded") and Modern Number (saved as "formal"): names, options, the page plan's heights and the styles.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_PRINT_OPTS, expandsTable, INVOICE_LAYOUTS, modernSheet, parsePrintOpts } from "./invoice-theme.ts";
import { modernFootMm, modernHeadMm, modernLineWeight, textLines, type ModernHead } from "./modern-sheet.ts";
import { itemRowMmSafe, paginatePrintItems, type PaginateCtx } from "./print-paginate.ts";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const block = css.slice(css.indexOf("/* Fix 940: the modern sheets"), css.indexOf("/* Settings workspace."));

test("the two layouts keep their saved ids and carry the new names; Elegant (General) is not one of them", () => {
  assert.deepEqual(["banded", "formal"].map((id) => INVOICE_LAYOUTS.find((l) => l.id === id)?.label), ["Modern Lines", "Modern Number"]);
  assert.deepEqual(["banded", "formal", "gen-elegant", "tally", "newcw"].map(modernSheet), ["lines", "number", null, null, null]);
});

test("the totals stand under the items unless the sheet's own tick is on; the older tick keeps its meaning for the other layouts", () => {
  const saved = parsePrintOpts(JSON.stringify({ expandTable: true }));
  assert.equal(expandsTable("banded", saved), false);
  assert.equal(expandsTable("tally", saved), true);
  assert.equal(expandsTable("formal", parsePrintOpts(JSON.stringify({ expandTable: false, expandModern: true }))), true);
  assert.equal(parsePrintOpts("").showTotalTop, undefined, "the large total shows until it is switched off");
  assert.equal(parsePrintOpts(JSON.stringify({ showTotalTop: false })).showTotalTop, false);
  assert.equal(DEFAULT_PRINT_OPTS.expandTable, true);
});

const head: ModernHead = {
  sheet: "lines", lang: "en", size: "small", companySize: "large", titleSize: "large", widthMm: 188, logo: true, company: "Crescent Water LLC", companyAr: "", title: "TAX INVOICE",
  contacts: ["Ajman, UAE", "Tel: 06", "a@b.c", "TRN: 100123456700003"], customer: "Blue Harbour LLC", customerMeta: ["Dubai", "06", "TRN: 1002"], correctionRows: 0, reason: "",
  refs: ["INV-1", "28/12/2026", "DO-1", "PO-1", "A101"], wideRefs: 0, totalTop: true, headerFontPt: 8, headerPadPx: null,
};

test("the planned header grows with long texts, larger letters and a second language, on both sheets", () => {
  for (const sheet of ["lines", "number"] as const) {
    const base = modernHeadMm({ ...head, sheet });
    assert.ok(base > 60 && base < 90, `${sheet} ${base}`);
    const address = "Warehouse 14, Al Quoz Industrial Area 3, Street 22B, near Oasis Centre, Dubai, United Arab Emirates";
    assert.ok(modernHeadMm({ ...head, sheet, customerMeta: [address, address, "TRN"] }) > base + 4);
    assert.ok(modernHeadMm({ ...head, sheet, size: "xlarge" }) > base + 4);
    assert.ok(modernHeadMm({ ...head, sheet, lang: "both", companyAr: "شركة" }) > base + 2);
  }
  const foot = { size: "small" as const, widthMm: 188, itemFontPt: 9, totalsFontPt: 10, hideMoney: false, totalsRows: 4, bankLines: 3, words: "Five Dirhams", terms: "30 days", signBoxes: 2, signMm: 33, sigOnCont: false, colTotal: false, contacts: ["Ajman", "Tel: 06"] };
  const number = modernFootMm({ ...foot, sheet: "number" }), lines = modernFootMm({ ...foot, sheet: "lines" });
  assert.ok(number.last > lines.last + 5 && number.cont > lines.cont + 5, "the contacts stand at the foot of Modern Number");
  assert.ok(modernFootMm({ ...foot, sheet: "lines", signBoxes: 4 }).last > lines.last + 40, "four signature boxes take two rows");
});

test("Arabic letters are not counted as wide ones, and an item's weight is its printed lines", () => {
  assert.equal(textLines("المنطقة الصناعية الثانية عجمان", 60, 12), 1);
  assert.equal(modernLineWeight({ description: "Short" }, false, [], 90, 9), 1.0715);
  assert.ok(modernLineWeight({ description: "Reverse osmosis membrane 4040 low pressure high rejection, complete with adaptors and seals" }, false, [], 60, 9) > 2);
  assert.ok(Math.abs(modernLineWeight({ description: "A" }, true, ["one", "two"], 90, 9) - 3 * 1.0715) < 0.001);
  // the planned row is not lower than the drawn one: 1.5 line height, 10 px padding, one line
  for (const pt of [8, 9, 11, 14]) for (const n of [1, 2, 4]) assert.ok(itemRowMmSafe(pt, n * 1.0715) >= pt * 0.352777 * 1.5 * n + (11 * 25.4) / 96 - 0.05, `${pt} pt, ${n} lines`);
});

test("the page plan uses the exact header on pages that print it, and other layouts are planned as before", () => {
  const ctx: PaginateCtx = { itemFontPt: 9, totalsFontPt: 10, halfPage: false, boxed: false, showLogo: true, showBank: true, showTerms: true, repeatHeader: true, voucher: false, hideMoney: false, topMm: 0, expandTable: false, footMm: { last: 100, cont: 10 } };
  const items = Array.from({ length: 40 }, () => ({ description: "x" }));
  const small = paginatePrintItems(items, { ...ctx, headMm: 70 })[0].items.length, tall = paginatePrintItems(items, { ...ctx, headMm: 140 })[0].items.length;
  assert.ok(small - tall >= 8, `${small} and ${tall} rows`);
  assert.equal(paginatePrintItems(items, { ...ctx, repeatHeader: false, headMm: 140 })[1].items.length > tall, true);
});

test("the styles fill nothing with colour, and the General layout Elegant keeps its own base", () => {
  assert.doesNotMatch(block, /background(-color)?:(?! ?(none|transparent))/, "white paper only");
  assert.doesNotMatch(css, /\.layout-banded|Fix 663/, "the old look is gone");
  for (const rule of css.match(/^\.invoice-a4\.layout-formal[^{]*/gm) || []) assert.match(rule, /\.gen-look/);
  assert.match(block, /\.modern-sheet :is\(\.invoice-bottom, \.invoice-extra-boxes, \.invoice-extra-box\) \{[^}]*outline: 0 !important/, "Save PDF draws boxes there");
});
