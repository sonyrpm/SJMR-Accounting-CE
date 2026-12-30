import assert from "node:assert/strict";
import test from "node:test";
import {
  itemRowMm,
  paginatePrintItems,
  tableBodyBudgetMm,
  type PaginateCtx,
} from "./print-paginate.ts";
import { bankDetailLines } from "./bank-lines.ts";
import { samplePrintDoc } from "./invoice-theme.ts";

function item(n: number) {
  return { description: `Item ${n}` };
}

function ctx(over: Partial<PaginateCtx> = {}): PaginateCtx {
  return {
    itemFontPt: 11,
    totalsFontPt: 12,
    halfPage: false,
    boxed: true,
    showLogo: true,
    showBank: false,
    showTerms: true,
    repeatHeader: true,
    voucher: false,
    hideMoney: false,
    topMm: 0,
    expandTable: true,
    ...over,
  };
}

test("round-off rows reserve extra space on the last page", () => {
  const plain = tableBodyBudgetMm(ctx(), true, true);
  const rounded = tableBodyBudgetMm(ctx({ extraTotalsRows: 2 }), true, true);
  assert.ok(plain - rounded > 8, `expected two totals rows of room, got ${plain - rounded}`);
});

test("3-item invoice stays on one page with leftover fill and room for signatures", () => {
  const pages = paginatePrintItems([item(1), item(2), item(3)], ctx());
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.isLast, true);
  assert.ok(pages[0]!.fillMm > 10, `fill should cover leftover space, got ${pages[0]!.fillMm}`);
});

test("15-item sample at 11pt is two pages so signatures are not clipped", () => {
  const items = Array.from({ length: 15 }, (_, i) => item(i + 1));
  const pages = paginatePrintItems(items, ctx());
  assert.equal(pages.length, 2, `expected 2 pages, got ${pages.length}`);
  assert.equal(pages.reduce((n, p) => n + p.items.length, 0), 15);
  assert.equal(pages[0]!.isLast, false);
  assert.equal(pages.at(-1)!.isLast, true);
  assert.ok(pages[0]!.items.length >= 1);
  assert.ok(pages.at(-1)!.items.length >= 1);
});

test("15-item invoice never spills to a third page at 11pt", () => {
  const items = Array.from({ length: 15 }, (_, i) => item(i + 1));
  const pages = paginatePrintItems(items, ctx());
  assert.ok(pages.length <= 2, `expected at most 2 pages, got ${pages.length}`);
});

test("16pt 15-item invoice is two pages", () => {
  const items = Array.from({ length: 15 }, (_, i) => item(i + 1));
  const pages = paginatePrintItems(items, ctx({ itemFontPt: 16, totalsFontPt: 16 }));
  assert.equal(pages.length, 2, `expected 2 pages at 16pt, got ${pages.length}`);
  assert.equal(pages.reduce((n, p) => n + p.items.length, 0), 15);
});

test("28-item invoice needs more than one page at 11pt", () => {
  const items = Array.from({ length: 28 }, (_, i) => item(i + 1));
  const pages = paginatePrintItems(items, ctx());
  assert.ok(pages.length >= 2, `expected at least 2 pages, got ${pages.length}`);
  assert.ok(pages.length <= 3, `should not explode, got ${pages.length}`);
});

test("larger item font fits fewer rows on the last page", () => {
  const items = Array.from({ length: 20 }, (_, i) => item(i + 1));
  const small = paginatePrintItems(items, ctx({ itemFontPt: 9 }));
  const large = paginatePrintItems(items, ctx({ itemFontPt: 16, totalsFontPt: 16 }));
  assert.ok(
    large.length >= small.length,
    `16pt should not use fewer pages than 9pt (${large.length} vs ${small.length})`,
  );
  const lastSmall = tableBodyBudgetMm(ctx({ itemFontPt: 9 }), true, true);
  const lastLarge = tableBodyBudgetMm(ctx({ itemFontPt: 16, totalsFontPt: 16 }), true, true);
  assert.ok(itemRowMm(16) > itemRowMm(9));
  assert.ok(
    Math.floor(lastLarge / itemRowMm(16)) <= Math.floor(lastSmall / itemRowMm(9)),
    "last-page row budget must shrink as the font grows",
  );
});

test("fill millimetres never exceed the last-page body budget", () => {
  const items = Array.from({ length: 3 }, (_, i) => item(i + 1));
  const c = ctx();
  const pages = paginatePrintItems(items, c);
  const budget = tableBodyBudgetMm(c, true, true);
  assert.ok(pages[0]!.fillMm <= budget);
});

test("receipts stay on one half page", () => {
  const pages = paginatePrintItems([item(1), item(2)], ctx({ halfPage: true }));
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.fillMm, 0);
});

test("Invoice Design short sample is one page; long sample is multi-page", () => {
  const short = samplePrintDoc("short");
  const long = samplePrintDoc("long");
  assert.equal(short.items.length, 3);
  assert.ok(long.items.length >= 12, `long sample should have many lines, got ${long.items.length}`);
  const design = ctx({ showBank: true, showTerms: true, showLogo: true, boxed: true });
  const shortPages = paginatePrintItems(short.items, design);
  const longPages = paginatePrintItems(long.items, design);
  assert.equal(shortPages.length, 1);
  assert.equal(shortPages[0]!.isLast, true);
  assert.ok(longPages.length >= 2, `long sample must show extra pages, got ${longPages.length}`);
  assert.equal(longPages[0]!.isLast, false);
  assert.equal(longPages.at(-1)!.isLast, true);
});

test("few-item sales documents fill leftover table space; long ones keep last-page totals", () => {
  const short = samplePrintDoc("short").items;
  const long = samplePrintDoc("long").items;
  const filled = paginatePrintItems(short, ctx());
  const compact = paginatePrintItems(short, ctx({ expandTable: false }));
  assert.equal(filled.length, 1);
  assert.ok(filled[0]!.fillMm > 10);
  assert.equal(compact[0]!.fillMm, 0);
  const longPages = paginatePrintItems(long, ctx());
  assert.ok(longPages.length >= 2);
  assert.equal(longPages[0]!.isLast, false);
  assert.equal(longPages.at(-1)!.isLast, true);
  const lastFill = longPages.at(-1)!.fillMm;
  const lastBudget = tableBodyBudgetMm(ctx(), true, true);
  assert.ok(lastFill <= lastBudget);
});

test("extra Customer ID row and a tall bank block reduce the last-page budget", () => {
  const base = tableBodyBudgetMm(ctx(), true, true);
  const meta = tableBodyBudgetMm(ctx({ metaExtraMm: 7.5 }), true, true);
  assert.ok(meta < base, "Customer ID row must reserve header height");
  const shortBank = tableBodyBudgetMm(ctx({ showBank: true, bankBlockMm: 10 }), true, true);
  const tallBank = tableBodyBudgetMm(ctx({ showBank: true, bankBlockMm: 80 }), true, true);
  assert.equal(shortBank, base);
  assert.ok(tallBank < base, "bank lines taller than the totals must shrink the item budget");
  const lines = bankDetailLines("Bank Name: ADCB\nCompany Name: EXAMPLE CO\nA/C No: 0000000000001\nIBAN No: AE000000000000000000001\nSWIFT Code: ADCBAEAA\n\nSee cashier");
  assert.equal(lines[0]?.label, "Bank Name");
  assert.equal(lines[0]?.value, "ADCB");
  assert.equal(lines[3]?.value, "AE000000000000000000001");
  assert.equal(lines[5]?.label, "");
  assert.equal(lines[5]?.raw, "See cashier");
});

test("delivery note qty total row still leaves fill on a short document", () => {
  const short = samplePrintDoc("short").items;
  const pages = paginatePrintItems(short, ctx({ hideMoney: true, showColTotal: true, showTerms: false, showBank: false }));
  assert.equal(pages.length, 1);
  assert.ok(pages[0]!.fillMm > 10);
  const withTotal = tableBodyBudgetMm(ctx({ hideMoney: true, showColTotal: true, showTerms: false }), true, true);
  const without = tableBodyBudgetMm(ctx({ hideMoney: true, showColTotal: false, showTerms: false }), true, true);
  assert.ok(withTotal < without, "qty total row must reserve height so the table does not overflow");
});
