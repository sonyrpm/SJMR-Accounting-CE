/** Fix 314: India GST invoices follow Settings > Currency, GST report rows use detail / total, UAE "#" column centred. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gstFittedColumns } from "./gst-fit.ts";

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const item = { quantity: 10, unit: "Nos", unitPrice: 99999, amount: 999990, taxable: 999990, tax: 179998.2, lineTotal: 1179988.2 };

test("the mark on item rows widens the GST figure columns", () => {
  const base = { layout: "gst-zoho" as const, items: [item as never], fmt, sumQty: 10, sumTaxable: 999990, total: 1179988.2, discount: 0, roundOff: 0, taxAmounts: [179998.2], markEm: 0.9, fontPt: 9, gapPt: null };
  const plain = gstFittedColumns({ ...base, detailMarkEm: 0 })!;
  const marked = gstFittedColumns({ ...base, detailMarkEm: 1.2 })!;
  assert.ok(marked.mm[6] > plain.mm[6], "amount column is wider with the mark");
  assert.ok(marked.mm[1] < plain.mm[1], "Description pays for it");
});

test("GST layouts honour show symbols, totals only and size", () => {
  const parts = src("src/components/print/gst/gst-parts.tsx");
  assert.match(parts, /symbolVisible\(role, display\)/);
  assert.match(parts, /scale=\{display\.scalePct \/ 100\}/);
  assert.match(src("src/components/print/gst/gst-sheet.css"), /\.g-mark \{ height: calc\(0\.85em \* var\(--mark-scale, 1\)\)/);
  for (const l of ["professional", "sample1", "tally", "zoho"]) {
    const s = src(`src/components/print/gst/gst-${l}.tsx`);
    assert.match(s, /role="detail" text=\{model\.fmt\(it\.unitPrice\)\}/, `${l}: rate has the detail mark`);
    assert.doesNotMatch(s, /<td className="g-right[^"]*">\{model\.fmt\(it\./, `${l}: no plain item amount left`);
  }
  const model = src("src/lib/gst-sheet-model.ts");
  assert.match(model, /detailMarkEm: markShown\("detail"\)/);
});

test("GST report screen: rows are detail, total row is total", () => {
  const r = src("src/routes/_authed/reports.tsx");
  assert.match(r, /gstCellText\(table, c, j, \(n\) => formatCurrency\(n, undefined, "detail"\)\)/);
  assert.match(r, /gstCellText\(table, c, j, \(n\) => formatCurrency\(n, undefined, "total"\)\)/);
});

test("UAE # column is centred", () => {
  assert.match(src("src/components/print-sheet.tsx"), /c === "sn" \? "num sn-cell"/);
  assert.match(src("src/styles.css"), /td\.num\.sn-cell \{ text-align: center !important; \}/);
});
