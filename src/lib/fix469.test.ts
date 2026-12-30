// Fix 469: blank space at the bottom of printed invoices (letterhead paper, "Extra space on top of PDF", measured layout spare)
// and the whole-page Invoice Design preview.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LETTERHEAD_SAVED_MM, SPARE_MM, paginatePrintItems, tableBodyBudgetMm, type PaginateCtx } from "./print-paginate.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const ctx = (over: Partial<PaginateCtx> = {}): PaginateCtx => ({
  itemFontPt: 11, totalsFontPt: 12, halfPage: false, boxed: true, showLogo: true, showBank: true, showTerms: true, repeatHeader: false,
  voucher: false, hideMoney: false, topMm: 0, expandTable: true, ...over,
});
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ description: `Item ${i + 1}`, quantity: 1 }));

test("letterhead paper gives the first page back the header the company box no longer takes", () => {
  const plain = tableBodyBudgetMm(ctx({ calibMm: 10 }), true, true);
  const lh = tableBodyBudgetMm(ctx({ calibMm: 10, letterheadSavedMm: LETTERHEAD_SAVED_MM.newcw }), true, true);
  assert.ok(Math.abs(lh - plain - LETTERHEAD_SAVED_MM.newcw) < 0.01, `${plain} -> ${lh}`);
  // pages without the full header are not touched
  assert.equal(tableBodyBudgetMm(ctx({ calibMm: 10, letterheadSavedMm: 26.5 }), false, false), tableBodyBudgetMm(ctx({ calibMm: 10 }), false, false));
  assert.ok(LETTERHEAD_SAVED_MM.newcw > 20 && LETTERHEAD_SAVED_MM.tally > 18);
});

test("the measured spare only lengthens the blank filler: rows never move to another page because of it", () => {
  const without = paginatePrintItems(items(60), ctx());
  const withSpare = paginatePrintItems(items(60), ctx({ spare: { last: 9, cont: 15 } }));
  assert.deepEqual(withSpare.map((p) => p.items.length), without.map((p) => p.items.length));
  withSpare.forEach((p, i) => {
    const add = p.isLast ? 9 : 15;
    if (without[i].fillMm > 0) assert.ok(Math.abs(p.fillMm - without[i].fillMm - add) < 0.11, `page ${i + 1}: ${without[i].fillMm} -> ${p.fillMm}`);
  });
  for (const v of Object.values(SPARE_MM)) assert.ok(v.last >= 0 && v.last <= 15 && v.cont >= 0 && v.cont <= 15);
});

test("wiring: print padding keeps the extra top space, the sheet passes letterhead + spare, boxed quotes reserve the header row", () => {
  const css = read("src/styles.css");
  assert.equal((css.match(/padding: calc\(8mm \+ var\(--inv-top-extra, 0mm\)\) 11mm 8mm !important;/g) || []).length, 2);
  assert.doesNotMatch(css, /^ {4}padding: 8mm 11mm 8mm !important;$/m);
  const sheet = read("src/components/print-sheet.tsx");
  assert.match(sheet, /spare: halfPage \|\| voucher \? undefined : SPARE_MM\[layout\]/);
  assert.match(sheet, /x\.margins && x\.letterhead \? LETTERHEAD_SAVED_MM\[layout\] \|\| 0 : 0/);
  assert.match(sheet, /boxed && \(kind === "invoice" \|\| kind === "quotation" \|\| kind === "proforma"\) \? 7\.5 : 0/);
});

test("Invoice Design: whole-page preview by default, one settings width on every tab, compact tips", async () => {
  const page = read("src/routes/_authed/invoice-design.tsx");
  assert.match(page, /"sjmr\.design-preview-fit"\) === "width" \? "width" : "page"/);
  assert.match(page, />\s*Whole page\s*</);
  assert.match(page, />\s*Fit width\s*</);
  assert.match(page, /className="invoice-design-grid grid gap-4 xl:grid-cols-\[minmax\(300px,440px\)_minmax\(0,1fr\)\]"/);
  assert.doesNotMatch(page, /tab === "table" \? "xl:grid-cols/);
  assert.doesNotMatch(page, /md:min-w-\[34rem\]/);
  const css = read("src/styles.css");
  assert.match(css, /\.invoice-design-grid > :first-child \.check-row \{\s*font-size: 13px;/);
});

test("preview scale: the whole page fits the panel width and the height left on the screen", async () => {
  const src = read("src/routes/_authed/invoice-design.tsx");
  const m = /export function previewScale\(fit: PreviewFit, widthPx: number, heightPx: number\): number \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(m, "previewScale found");
  const PAGE_PX = (297 / 25.4) * 96;
  const fn = new Function("fit", "widthPx", "heightPx", "PAGE_PX", "PAGE_W_PX", m![1]) as (f: string, w: number, h: number, p: number, pw: number) => number;
  const s = fn("page", 1100, 860, PAGE_PX, 794);
  assert.ok(s * PAGE_PX <= 860 - 24 + 0.5, "page height fits");
  assert.ok(fn("width", 1100, 860, PAGE_PX, 794) > s, "fit width is wider");
  assert.equal(fn("page", 3000, 3000, PAGE_PX, 794), 1);
});
