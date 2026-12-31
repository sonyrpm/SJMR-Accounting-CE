import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DESC_MIN_PCT, fitColumnMm, fitColumnWidths, fitGapPt, moneyEm, textEm } from "./fit-columns.ts";
import { GST_COL_MM, columnLines, gstFittedColumns } from "./gst-fit.ts";
import { itemLineWeight } from "./print-paginate.ts";
import { parsePrintOpts } from "./invoice-theme.ts";

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
const cols = ["sn", "desc", "qty", "unitPrice", "amount", "vat", "totalAmount"];
const base = { sn: 6, desc: 40, qty: 8, unitPrice: 12, amount: 12, vat: 10, totalAmount: 12 };

test("the tick is on by default (a layout saved with it off stays off); the gap is empty (layout spacing) or 0 to 6 pt", () => {
  const opts = parsePrintOpts(JSON.stringify({}));
  assert.equal(opts.fitNumbers, true);
  assert.equal(parsePrintOpts(JSON.stringify({ fitNumbers: false })).fitNumbers, false);
  assert.equal(opts.numberGapPt, null);
  assert.equal(parsePrintOpts(JSON.stringify({ numberGapPt: 4 })).numberGapPt, 4);
  // the Fix 311 key (saved as 2 by every design save) is not read any more
  assert.equal(parsePrintOpts(JSON.stringify({ fitGapPt: 2 })).numberGapPt, null);
  assert.equal(fitGapPt(""), null);
  assert.equal(fitGapPt(0), 0);
  assert.equal(fitGapPt(9), 6);
  assert.equal(fitGapPt(-1), 0);
  assert.equal(fitGapPt("x"), null);
  assert.equal(fitGapPt(1.3), 1.5);
});

test("figures that already fit change nothing at all", () => {
  const need = { qty: textEm("2"), unitPrice: moneyEm("300.00", { imageEm: 1.04 }), amount: moneyEm("600.00", { imageEm: 1.04 }), vat: moneyEm("30.00", { imageEm: 1.04 }), totalAmount: moneyEm("630.00", { imageEm: 1.04 }, true) };
  const fit = fitColumnWidths({ cols, widths: base, needEm: need, fontPt: 10, gapPt: 2 });
  assert.equal(fit.changed, false);
  assert.deepEqual(fit.widths, base);
  assert.equal(fit.descFactor, 1);
});

test("big figures widen only their columns, by what they need; Description pays exactly that", () => {
  const mark = { imageEm: 1.04 };
  const need = { qty: textEm("1000"), unitPrice: moneyEm("800.00", mark), amount: moneyEm("800,000.00", mark), vat: moneyEm("40,000.00", mark), totalAmount: moneyEm("840,000.00", mark, true) };
  const fit = fitColumnWidths({ cols, widths: base, needEm: need, fontPt: 10, gapPt: 2 });
  assert.equal(fit.changed, true);
  // untouched columns stay put
  assert.equal(fit.widths.sn, base.sn);
  assert.equal(fit.widths.qty, base.qty);
  assert.equal(fit.widths.unitPrice, base.unitPrice);
  for (const c of ["amount", "vat", "totalAmount"]) assert.ok(fit.widths[c] >= (base as Record<string, number>)[c]);
  const total = Object.values(fit.widths).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 100) < 0.31, `still 100%: ${total}`);
  assert.ok(fit.widths.desc < base.desc && fit.widths.desc >= DESC_MIN_PCT);
  assert.ok(fit.descFactor < 1);
  // a bigger gap asks for more room; below the cell padding the padding is what counts
  const wide = fitColumnWidths({ cols, widths: base, needEm: need, fontPt: 10, gapPt: 6 });
  const tight = fitColumnWidths({ cols, widths: base, needEm: need, fontPt: 10, gapPt: 0 });
  assert.ok(wide.widths.amount > fit.widths.amount && fit.widths.amount >= tight.widths.amount);
});

test("Description never goes below 20% of the table", () => {
  const huge = { amount: 40, vat: 40, totalAmount: 40 };
  const fit = fitColumnWidths({ cols, widths: base, needEm: huge, fontPt: 10, gapPt: 2 });
  assert.ok(fit.widths.desc >= DESC_MIN_PCT - 0.05, String(fit.widths.desc));
});

test("millimetre layouts follow the same rule; the column lines move with the columns", () => {
  const mm = [11, 68, 22, 22, 22, 10, 33];
  const fit = fitColumnMm({ mm, descIndex: 1, needEm: [undefined, undefined, undefined, undefined, undefined, undefined, 12], fontPt: 9, gapPt: 2 });
  assert.equal(fit.changed, true);
  assert.ok(fit.mm[6] > 33 && fit.mm[1] < 68);
  assert.ok(Math.abs(fit.mm.reduce((a, b) => a + b, 0) - 188) < 0.2);
  assert.deepEqual(columnLines([10, 20, 30]), [10, 30]);
});

test("GST layouts: base millimetres equal the layouts' own; small amounts shrink to the figure, big amounts widen", () => {
  const files: Record<string, string> = { "gst-tally": "STANDARD_COLS", "gst-sample1": "S1_COLS", "gst-zoho": "CORPORATE_COLS", "gst-professional": "PRO_COLS" };
  for (const [layout, name] of Object.entries(files)) {
    const src = read(`../components/print/gst/${layout}.tsx`);
    const m = new RegExp(`export const ${name} = \\{([^}]*)\\}`).exec(src)!;
    const nums = [...m[1].matchAll(/:\s*([0-9.]+)/g)].map((x) => Number(x[1]));
    assert.deepEqual(nums, [...GST_COL_MM[layout as keyof typeof GST_COL_MM]], layout);
  }
  const fmt = (n: number) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const small = { quantity: 2, unit: "Nos", unitPrice: 300, amount: 600, taxable: 600, tax: 108, lineTotal: 708 };
  const big = { quantity: 100000, unit: "Nos", unitPrice: 999999, amount: 99999900000, taxable: 99999900000, tax: 17999982000, lineTotal: 117999882000 };
  const input = (it: typeof small, layout: keyof typeof GST_COL_MM) => ({ layout, items: [it], fmt, sumQty: it.quantity, sumTaxable: it.amount, total: it.lineTotal, discount: 0, roundOff: 0, taxAmounts: [it.tax], markEm: 1, fontPt: 9, gapPt: 2 });
  for (const layout of Object.keys(GST_COL_MM) as (keyof typeof GST_COL_MM)[]) {
    // Fix 313: small figures = columns shrink to figure + space, Description wider, total width unchanged
    const tight = gstFittedColumns(input(small, layout));
    assert.ok(tight && tight.mm[1] > GST_COL_MM[layout][1], `${layout} small`);
    assert.ok(Math.abs(tight.mm.reduce((a, b) => a + b, 0) - GST_COL_MM[layout].reduce((a, b) => a + b, 0)) < 0.3, `${layout} small total`);
    const fit = gstFittedColumns(input(big, layout));
    assert.ok(fit && fit.mm[1] < GST_COL_MM[layout][1], `${layout} big`);
  }
});

test("pagination: the normal Description counts as before; a narrower one counts the extra wrapped lines", () => {
  const it = { description: "x".repeat(60), extraDesc: "" };
  assert.equal(itemLineWeight(it), 1);
  assert.equal(itemLineWeight(it, false, 0, 1), 1);
  assert.equal(itemLineWeight(it, false, 0, 0.5), 2);
  const cw = { description: "y".repeat(40), extraDesc: "" };
  assert.ok(itemLineWeight(cw, true, 10, 0.5) >= itemLineWeight(cw, true, 10, 1));
});

test("wiring: the tick is on the design screen and every layout reads the fitted widths", () => {
  const design = read("../routes/_authed/invoice-design.tsx");
  assert.match(design, /setOpt\("fitNumbers", v\)/);
  assert.match(design, /setOpt\("numberGapPt", n\)/);
  // while ticked, the manual Width % boxes are locked and a typed width is ignored
  assert.match(design, /disabled=\{!shown \|\| opts\.fitNumbers !== false\}/);
  assert.match(design, /if \(!visible\.includes\(id\) \|\| opts\.fitNumbers !== false\) return;/);
  const sheet = read("../components/print-sheet.tsx");
  assert.match(sheet, /const widths = fitted \? fitted\.widths :/);
  assert.match(sheet, /: fitted\n\s+\? fitted\.descFactor\n\s+: 1,/, "Fix 439: with the page extras off the plan uses the fitted Description as before");
  assert.match(sheet, /widths: fitted \? fitted\.widths : columnWidths\(cols, opts\.headerWidths\)/);
  for (const f of ["gst-tally", "gst-sample1", "gst-zoho", "gst-professional"]) assert.match(read(`../components/print/gst/${f}.tsx`), /model\.colsMm \?\?/);
  assert.match(read("./gst-sheet-model.ts"), /charsPerLine: Math\.max\(8, Math\.floor\(budget\.charsPerLine \* \(fitted \? fitted\.descFactor : 1\) \* sideFactor \* pageExtrasFontFactor\(px\)\)\)/);
});
