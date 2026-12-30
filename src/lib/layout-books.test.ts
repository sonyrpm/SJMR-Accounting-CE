/**
 * Fix 90: a country's books list and print only that country's layouts (a saved layout of the other kind is hidden and
 * replaced by the default, the database is not touched); "Expand item table" works on every layout and is saved per layout.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { INVOICE_LAYOUTS, layoutAllowed, layoutForBooks, parsePrintOpts } from "./invoice-theme.ts";
import { paginateGst } from "./gst-layouts.ts";
import { buildGstModel } from "./gst-sheet-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("India books allow only GST layouts, every other country only the others", () => {
  for (const l of INVOICE_LAYOUTS) {
    assert.equal(layoutAllowed(l.id, true), Boolean(l.india), `${l.id} in India books`);
    assert.equal(layoutAllowed(l.id, false), !l.india && !l.general, `${l.id} in UAE books`);
    assert.equal(layoutAllowed(l.id, false, true), Boolean(l.general), `${l.id} in General books`);
  }
  assert.equal(layoutAllowed("tally", true), false);
  assert.equal(layoutAllowed("gst-zoho", false), false);
});

test("a saved layout of the other kind is replaced by the country's default; allowed layouts are kept", () => {
  assert.equal(layoutForBooks("tally", true), "gst-sample1");
  assert.equal(layoutForBooks("newcw", true), "gst-sample1");
  assert.equal(layoutForBooks("gst-professional", true), "gst-professional");
  assert.equal(layoutForBooks("gst-zoho", false), "tally");
  assert.equal(layoutForBooks("zoho", false), "zoho");
});

test("wiring: the design list, the first load and the print all use the same rule; New CW no longer forces the expand option", () => {
  const design = read("src/routes/_authed/invoice-design.tsx");
  assert.ok(design.includes("layoutAllowed(opt.id, indiaBooks, generalBooks)") && design.includes("layoutAllowed(c.base, indiaBooks, generalBooks)"));
  assert.ok(design.includes("layoutForBooks(asLayout(d?.invoice_design || settings.invoice_design), indiaBooks, generalBooks)"));
  assert.ok(!design.includes("always on in New CW"));
  assert.ok(design.includes('<Check checked={expandsTable(layout, opts)} onChange'));
  const sheet = read("src/components/print-sheet.tsx");
  assert.ok(sheet.includes("layoutForBooks(asLayout(settings.invoice_design)"));
  assert.match(sheet, /New CW fills the page[\s\S]{0,200}expandTable:\s*Boolean\(opts\.expandTable\)\s*&&/);
});

test("GST layouts: the expand option is read from the layout's own print options and puts the compact class on the last page only", () => {
  const settings = { invoice_print_opts: JSON.stringify({ expandTable: false }), currency: "INR", state_code: "27", vat_trn: "27AAPFU0939F1ZV" } as never;
  const doc = { items: [], totalAmount: 0, subtotal: 0, discount: 0, vatAmount: 0, no: "1", date: "2026-10-01" } as never;
  assert.equal(buildGstModel("invoice", "gst-sample1", settings, doc).expand, false);
  assert.equal(buildGstModel("invoice", "gst-sample1", { ...(settings as object), invoice_print_opts: "" } as never, doc).expand, true);
  assert.equal(parsePrintOpts(JSON.stringify({ expandTable: false })).expandTable, false);
  const gst = read("src/components/print/gst/gst-sheet.tsx");
  assert.ok(gst.includes('!model.expand && page.isLast ? " g-compact" : ""'));
  assert.ok(read("src/components/print/gst/gst-sheet.css").includes(".gst-sheet.g-compact .g-items { flex: 0 0 auto; }"));
});

test("GST page split: when the rows do not fit beside the totals they are shared between the last two pages, not left as one or two rows on the first", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ description: `Item ${i + 1}` }));
  const pages = paginateGst(rows, { midMm: 200, lastMm: 30, fontPt: 9, charsPerLine: 40 });
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map((p) => p.items.length), [3, 3]);
  const one = paginateGst(rows.slice(0, 2), { midMm: 200, lastMm: 5, fontPt: 9, charsPerLine: 40 });
  assert.deepEqual(one.map((p) => p.items.length), [1, 1]);
  const fits = paginateGst(rows, { midMm: 200, lastMm: 120, fontPt: 9, charsPerLine: 40 });
  assert.equal(fits.length, 1);
});

test("expand option is per layout: a layout opened for the first time starts expanded; a layout you switched off stays off, the others do not follow", async () => {
  const { switchDesign } = await import("./invoice-custom-layouts.ts");
  const { switchLayoutProfile } = await import("./invoice-layout-profiles.ts");
  const off = { invoice_print_opts: JSON.stringify({ logo: true, expandTable: false }), invoice_text_size: "large" };
  const a = switchDesign({ layout: "gst-tally", profiles: {}, customs: [], activeCustom: "" }, off, { builtin: "gst-professional" });
  assert.equal(a.fresh, true);
  assert.equal(JSON.parse(String(a.load.invoice_print_opts)).expandTable, true, "Professional starts expanded");
  assert.equal(JSON.parse(String(a.load.invoice_print_opts)).logo, true, "the other values are still copied");
  // back to the layout that was switched off: its own saved choice returns
  const back = switchDesign(a.state, a.load as Record<string, unknown>, { builtin: "gst-tally" });
  assert.equal(JSON.parse(String(back.load.invoice_print_opts)).expandTable, false);
  const b = switchLayoutProfile({}, "tally", off, "zoho");
  assert.equal(JSON.parse(String(b.load.invoice_print_opts)).expandTable, true);
});
