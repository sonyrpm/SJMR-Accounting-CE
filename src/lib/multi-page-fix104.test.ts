import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { paginatePrintItems, type PaginateCtx } from "./print-paginate.ts";
import { MIN_LAST_ROWS, paginateGst } from "./gst-layouts.ts";
import { asBorderMm, asMaxRows, asMinLastRows, borderCss, borderPrintedMm, borderPx, parsePrintOpts } from "./invoice-theme.ts";
import { buildGstModel } from "./gst-sheet-model.ts";
import type { PrintDoc } from "./invoice-theme.ts";
import type { Setting } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const item = (n: number) => ({ description: `Item ${n}`, extraDesc: "" });
const items = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1));
const gst = { midMm: 200, lastMm: 120, fontPt: 9, charsPerLine: 40, padMm: 3.1 };
const rowMm = 3.1 + 9 * 0.3528 * 1.32;

function ctx(over: Partial<PaginateCtx> = {}): PaginateCtx {
  return { itemFontPt: 11, totalsFontPt: 12, halfPage: false, boxed: true, showLogo: true, showBank: false, showTerms: true, repeatHeader: true, voucher: false, hideMoney: false, topMm: 0, expandTable: true, ...over };
}

test("GST pages: rows that fit one page with the totals stay on one page", () => {
  const n = Math.floor(gst.lastMm / rowMm);
  assert.equal(paginateGst(items(n), gst).length, 1);
  assert.equal(paginateGst(items(n + 1), gst).length, 2);
});

test("GST pages: the first page is filled before the second starts, and the last page keeps three rows", () => {
  const n = Math.floor(gst.lastMm / rowMm) + 1;
  const pages = paginateGst(items(n), gst);
  assert.equal(pages.length, 2);
  assert.equal(pages[1].items.length, MIN_LAST_ROWS);
  assert.equal(pages[0].items.length, n - MIN_LAST_ROWS);
  assert.deepEqual(pages.flatMap((p) => p.items), items(n));
  // earlier versions split the rows in halves: the first page had about half the rows
  assert.ok(pages[0].items.length > pages[1].items.length * 2);
});

test("GST pages: a long invoice fills every page but the last, last page fits the totals", () => {
  const pages = paginateGst(items(90), gst);
  const per = Math.floor(gst.midMm / rowMm);
  for (const p of pages.slice(0, -1)) assert.ok(p.items.length >= per - 1, `${p.items.length} < ${per - 1}`);
  const last = pages[pages.length - 1];
  assert.ok(last.items.length >= MIN_LAST_ROWS);
  assert.ok(last.items.length * rowMm <= gst.lastMm + 0.001);
  assert.deepEqual(pages.map((p) => p.startNo), pages.map((_, i) => pages.slice(0, i).reduce((s, p) => s + p.items.length, 0)));
});

test("GST pages: 'most rows per page' is a hard limit", () => {
  const pages = paginateGst(items(20), { ...gst, maxRows: 8 });
  assert.ok(pages.every((p) => p.items.length <= 8));
  assert.deepEqual(pages.flatMap((p) => p.items), items(20));
  assert.equal(paginateGst(items(8), { ...gst, maxRows: 8 }).length, 1);
  assert.equal(paginateGst(items(9), { ...gst, maxRows: 8 }).length, 2);
});

test("GST pages: 'fewest rows on the last page' decides how many rows move to the last page", () => {
  const n = Math.floor(gst.lastMm / rowMm) + 1;
  for (const k of [1, 3, 6]) {
    const pages = paginateGst(items(n), { ...gst, minLastRows: k });
    assert.equal(pages.length, 2);
    assert.equal(pages[1].items.length, k);
  }
  assert.equal(asMinLastRows(undefined), 3);
  assert.equal(asMinLastRows(0), 3);
  assert.equal(asMinLastRows(99), 10);
  assert.equal(asMinLastRows(1), 1);
  assert.equal(parsePrintOpts(JSON.stringify({ minLastRows: 5 })).minLastRows, 5);
  const one = paginatePrintItems(items(14), ctx({ minLastRows: 1 }));
  const six = paginatePrintItems(items(14), ctx({ minLastRows: 6 }));
  assert.ok(one.at(-1)!.items.length >= 1 && six.at(-1)!.items.length >= 6, `${one.at(-1)!.items.length} / ${six.at(-1)!.items.length}`);
  assert.ok(one[0].items.length > six[0].items.length);
});

test("GST pages: a brought-forward row takes room on every page after the first", () => {
  const plain = paginateGst(items(60), gst);
  const carried = paginateGst(items(60), { ...gst, broughtMm: 7.5 });
  assert.ok(carried.length >= plain.length);
  assert.ok(carried[1].items.length <= plain[1].items.length);
});

test("classic pages: signatures off on pages before the last gives them more rows", () => {
  const list = items(60);
  const withSig = paginatePrintItems(list, ctx({ sigOnCont: true }));
  const without = paginatePrintItems(list, ctx({ sigOnCont: false }));
  assert.ok(without[0].items.length > withSig[0].items.length, `${without[0].items.length} <= ${withSig[0].items.length}`);
  assert.deepEqual(without.flatMap((p) => p.items), list);
});

test("classic pages: the last page keeps at least three rows and 'most rows' limits every page", () => {
  const pages = paginatePrintItems(items(14), ctx());
  assert.equal(pages.at(-1)!.items.length >= 3, true);
  const capped = paginatePrintItems(items(30), ctx({ maxRows: 10 }));
  assert.ok(capped.every((p) => p.items.length <= 10), capped.map((p) => p.items.length).join(","));
  assert.deepEqual(capped.flatMap((p) => p.items), items(30));
  assert.equal(paginatePrintItems(items(10), ctx({ maxRows: 10, expandTable: false })).length, paginatePrintItems(items(10), ctx({ expandTable: false })).length);
});

test("the options: border thickness 0.20 to 1.00 mm in whole printed pixels, defaults, rows limit", () => {
  assert.equal(asBorderMm(undefined), 0.3);
  assert.equal(asBorderMm(0.05), 0.2);
  assert.equal(asBorderMm(7), 1);
  assert.equal(asBorderMm("0.43"), 0.45);
  assert.equal(borderPx(0.2), 1);
  assert.equal(borderPx(0.3), 1);
  assert.equal(borderPx(0.5), 2);
  assert.equal(borderPx(1), 4);
  assert.equal(borderCss(0.7), "3px");
  assert.equal(borderPrintedMm(0.3), 0.26);
  assert.equal(borderPrintedMm(1), 1.06);
  assert.equal(asMaxRows(""), 0);
  assert.equal(asMaxRows(2), 5);
  assert.equal(asMaxRows(200), 60);
  assert.equal(asMaxRows(15), 15);
  const defaults = parsePrintOpts("");
  assert.deepEqual([defaults.borderMm, defaults.sigLastOnly, defaults.stampLastOnly, defaults.carryForward, defaults.maxRows], [0.3, true, true, false, 0]);
  const set = parsePrintOpts(JSON.stringify({ borderMm: 0.6, sigLastOnly: false, stampLastOnly: false, carryForward: true, maxRows: 12 }));
  assert.deepEqual([set.borderMm, set.sigLastOnly, set.stampLastOnly, set.carryForward, set.maxRows], [0.6, false, false, true, 12]);
});

const settings = { company_name: "Shop", vat_trn: "27AAPFU0939F1ZV", state_code: "27", currency: "INR", currency_symbol: "INR", invoice_print_opts: "", bank_details: "Bank: X" } as unknown as Setting;
function doc(n: number): PrintDoc {
  const lines = Array.from({ length: n }, (_, i) => ({ description: `Rice ${i + 1}`, hsnCode: "1006", extraDesc: "", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5, vatRate: 5, taxParts: [{ component: "CGST", rate: 2.5, taxable: 100, amount: 2.5 }, { component: "SGST", rate: 2.5, taxable: 100, amount: 2.5 }] }));
  return { no: "INV-1", date: "2026-10-11", customerName: "Buyer", customerTrn: "24AAACB1234C1Z5", subtotal: n * 100, discount: 0, vatAmount: n * 5, totalAmount: n * 105, placeOfSupplyName: "Gujarat", placeOfSupplyCode: "24", taxLines: [{ label: "CGST", amount: n * 2.5 }, { label: "SGST", amount: n * 2.5 }], items: lines } as unknown as PrintDoc;
}

test("GST model: options reach the pages (signature on continued pages, carried forward totals)", () => {
  const base = buildGstModel("invoice", "gst-professional", settings, doc(60));
  assert.equal(base.sigOnCont, false);
  assert.equal(base.carryForward, false);
  assert.ok(base.pages.every((p) => p.broughtIn === 0 && p.carriedOut === 0));
  const opts = JSON.stringify({ sigLastOnly: false, stampLastOnly: false, carryForward: true });
  const on = buildGstModel("invoice", "gst-professional", { ...settings, invoice_print_opts: opts } as Setting, doc(60));
  assert.equal(on.sigOnCont, true);
  assert.equal(on.stampOnCont, true);
  assert.equal(on.carryForward, true);
  assert.equal(on.pages[0].broughtIn, 0);
  assert.equal(on.pages[0].carriedOut, Math.round(on.pages[0].items.reduce((s, it) => s + it.lineTotal, 0) * 100) / 100);
  assert.equal(on.pages[1].broughtIn, on.pages[0].carriedOut);
  assert.equal(on.pages.at(-1)!.carriedOut, 0);
  // signatures on every page leave less room for rows
  assert.ok(on.pages[0].items.length < base.pages[0].items.length);
  const capped = buildGstModel("invoice", "gst-zoho", { ...settings, invoice_print_opts: JSON.stringify({ maxRows: 10 }) } as Setting, doc(35));
  assert.ok(capped.pages.every((p) => p.items.length <= 10));
});

test("wiring: border variable, signatures and stamp last page only, carried forward, Corporate totals band, designer fields", () => {
  const sheet = read("src/components/print-sheet.tsx");
  assert.match(sheet, /"--inv-line": borderCss\(opts\.borderMm\)/);
  assert.match(sheet, /const showSigs = isLast \|\| opts\.sigLastOnly === false/);
  assert.match(sheet, /const showMarks = isLast \|\| opts\.stampLastOnly === false/);
  assert.match(sheet, /\{showSigs \? \(\s*<footer className="invoice-a4-foot">/);
  assert.match(sheet, /isLast && !hideMoney && !newcw && !zohoBand/);
  assert.match(sheet, /zoho-foot-left/);
  assert.match(sheet, /className="invoice-bf"/);
  assert.match(sheet, /foot-continued-box/);
  const gstSheet = read("src/components/print/gst/gst-sheet.tsx");
  assert.match(gstSheet, /"--inv-line": borderCss\(/);
  for (const f of ["gst-professional", "gst-zoho", "gst-tally", "gst-sample1"]) {
    const src = read(`src/components/print/gst/${f}.tsx`);
    assert.match(src, /<ContBar /, f);
    assert.match(src, /model\.sigOnCont \? <ContSigns/, f);
    assert.match(src, /<BroughtRow /, f);
  }
  const design = read("src/routes/_authed/invoice-design.tsx");
  for (const k of ["borderMm", "sigLastOnly", "stampLastOnly", "carryForward", "maxRows", "minLastRows"]) assert.match(design, new RegExp(k));
  // no border thickness is written in fixed pixels or millimetres in the invoice rules any more (tables of other screens excluded)
  const css = read("src/styles.css");
  assert.doesNotMatch(css.slice(css.indexOf(".invoice-a4-table {")), /\.invoice-a4-table \{[^}]*border:1px solid/);
});
