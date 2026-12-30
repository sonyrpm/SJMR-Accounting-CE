import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { GST_COL_ORDER, GST_LAYOUT_COLS, parseGstView, resolveGstView, visibleWidths } from "./gst-view.ts";
import { GST_COL_MM } from "./gst-fit.ts";
import { buildGstModel } from "./gst-sheet-model.ts";
import { samplePrintDoc, parsePrintOpts } from "./invoice-theme.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const LAYOUTS = ["gst-tally", "gst-sample1", "gst-zoho", "gst-professional"] as const;

test("Fix 359: nothing set = what every layout printed before (all columns, words, bank, no notes, no strip)", () => {
  for (const layout of LAYOUTS) {
    const r = resolveGstView(layout, undefined);
    assert.equal(r.anyHidden, false, layout);
    assert.deepEqual([r.logo, r.companyName, r.address, r.phone, r.email, r.terms, r.poNo, r.words, r.bank, r.signCompany], Array(10).fill(true), layout);
    assert.deepEqual([r.website, r.time, r.notes, r.received, r.delivered], Array(5).fill(false), layout);
    for (const k of GST_LAYOUT_COLS[layout]) assert.equal(r.col[k], true, `${layout} ${k}`);
  }
  // D/O No and the customer signature: only where the layout printed them before
  assert.deepEqual(LAYOUTS.map((l) => resolveGstView(l, undefined).doNo), [true, true, false, false]);
  assert.deepEqual(LAYOUTS.map((l) => resolveGstView(l, undefined).signCustomer), [false, true, true, true]);
});

test("Fix 359: saved values are checked; unknown keys, long text and bad numbers are dropped", () => {
  const v = parseGstView({ logo: false, bogus: 1, cols: { qty: false, nope: false, rate: "x" }, labels: { qty: "  Nos  ", rate: "" }, signText: "x".repeat(200), totalsPt: 99 });
  assert.equal(v.logo, false);
  assert.deepEqual(v.cols, { qty: false });
  assert.deepEqual(v.labels, { qty: "Nos" });
  assert.equal(v.signText?.length, 60);
  assert.equal(v.totalsPt, undefined);
  assert.equal(parseGstView({ totalsPt: 8.3 }).totalsPt, 8.5);
  assert.deepEqual(parseGstView("junk"), {});
  assert.equal(parsePrintOpts(JSON.stringify({ gstView: { words: false } })).gstView?.words, false);
});

test("Fix 359: a hidden column gives its width to the description; the page width stays the same", () => {
  for (const layout of LAYOUTS) {
    const base = GST_COL_MM[layout];
    const order = GST_COL_ORDER[layout];
    assert.equal(order.length, base.length, layout);
    const total = base.reduce((a, b) => a + b, 0);
    const keys = GST_LAYOUT_COLS[layout];
    const hidden = Object.fromEntries(keys.map((k) => [k, false]));
    const w = visibleWidths(base, order, hidden);
    assert.equal(w.length, base.length - keys.length, layout);
    assert.equal(Math.round(w.reduce((a, b) => a + b, 0) * 100) / 100, total, `${layout}: same total width`);
    assert.ok(w[1] > base[1], layout);
  }
});

test("Fix 359: the print model carries the choices (columns, words, notes, extra room on the last page)", () => {
  const settings = (view: unknown, layout = "gst-professional") => ({ company_name: "Seller Co", currency: "INR", tax_regime: "IN", invoice_print_opts: JSON.stringify({ gstView: view }), invoice_design: layout }) as never;
  const items = Array.from({ length: 30 }, (_, i) => ({ description: `Item ${i + 1}`, quantity: 1, unitPrice: 10, amount: 10, vatAmount: 1.8, hsnCode: "9985" }));
  const doc = { ...samplePrintDoc(), notes: "Pay within 7 days", items, subtotal: 300, vatAmount: 54, totalAmount: 354, taxLines: [{ label: "IGST 18%", amount: 54 }] } as never;
  const plain = buildGstModel("invoice", "gst-professional", settings({}), doc);
  const full = buildGstModel("invoice", "gst-professional", settings({ notes: true, received: true, cols: { gst: false, total: false } }), doc);
  assert.equal(plain.notesText, "");
  assert.equal(full.notesText, "Pay within 7 days");
  assert.equal(full.v.col.gst, false);
  assert.equal(full.colsMm?.length, 7);
  assert.ok(full.pages.at(-1)!.items.length <= plain.pages.at(-1)!.items.length || full.pages.length >= plain.pages.length, "the last page holds less when notes and the strip are on");
  const noBank = buildGstModel("invoice", "gst-tally", { company_name: "S", currency: "INR", tax_regime: "IN", bank_details: "Bank X\nA/c 1", invoice_print_opts: JSON.stringify({ gstView: { bank: false } }) } as never, doc);
  assert.deepEqual(noBank.bank, []);
});

test("Fix 359: wiring pins (panels in Invoice Design, option group, layouts use the resolved view)", () => {
  const d = read("src/routes/_authed/invoice-design.tsx");
  for (const name of ["GstHeaderCard", "GstTableCard", "GstTotalsCard", "GstSignCard"]) assert.match(d, new RegExp(`<${name}`), name);
  for (const f of ["gst-tally", "gst-sample1", "gst-zoho", "gst-professional"]) assert.match(read(`src/components/print/gst/${f}.tsx`), /model\.v\b/, f);
  assert.match(read("src/lib/invoice-theme.ts"), /gstView: parsed\.gstView/);
});
