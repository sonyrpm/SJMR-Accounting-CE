// CE Fix 6 (ACC Fix 965): a General company without tax prints no tax column, no tax total and no second, equal amount column, also when its settings hold the
// starting values of a new company (they switch the column on). A document saved with tax prints its tax.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generalPrintSettings } from "./general-print.ts";
import { freshHeaderPrintOpts } from "./invoice-header.ts";
import { INVOICE_LAYOUTS, invoiceTableCols, parsePrintOpts } from "./invoice-theme.ts";
import type { Setting } from "./types.ts";

const books = (taxOn: boolean, layout = "gen-classic", more: Record<string, unknown> = {}) => ({
  tax_regime: "GEN", general_tax: JSON.stringify({ taxOn, taxName: "Levy", taxIdLabel: "TIN", countryCode: "KE", defaultRatePct: taxOn ? 16 : 0 }),
  invoice_design: layout, invoice_print_opts: JSON.stringify({ ...freshHeaderPrintOpts(), showVatTotal: true, showTaxable: true, colVatPct: true, ...more }),
}) as unknown as Setting;
const cols = (s: Setting) => invoiceTableCols(s.invoice_design as never, parsePrintOpts(s.invoice_print_opts));

test("no tax: every General layout prints one amount column and no tax", () => {
  const layouts = INVOICE_LAYOUTS.filter((l) => l.general && !l.hidden).map((l) => l.id);
  assert.ok(layouts.length >= 10, "the General layouts are checked");
  for (const layout of layouts) {
    const s = generalPrintSettings(books(false, layout), { vatAmount: 0 });
    const shown = cols(s), opts = parsePrintOpts(s.invoice_print_opts);
    assert.deepEqual(shown.filter((c) => c === "vat" || c === "vatPct"), [], layout);
    assert.equal(shown.filter((c) => c === "amount" || c === "totalAmount").length, 1, layout);
    assert.equal(opts.showVatTotal, false, layout);
    assert.equal(opts.showTaxable, false, layout);
  }
});

test("the only amount column is never taken away, and an own heading stays", () => {
  assert.ok(cols(generalPrintSettings(books(false, "gen-classic", { colAmount: false }), { vatAmount: 0 })).includes("totalAmount"));
  const plain = parsePrintOpts(generalPrintSettings(books(false), { vatAmount: 0 }).invoice_print_opts);
  assert.equal(plain.headerLabels?.amount?.en, "Amount");
  assert.equal(plain.headerLabels?.unitPrice?.en, "Rate");
  const own = parsePrintOpts(generalPrintSettings(books(false, "gen-classic", { headerLabels: { amount: { en: "Sum" } } }), { vatAmount: 0 }).invoice_print_opts);
  assert.equal(own.headerLabels?.amount?.en, "Sum");
});

test("with tax, or for a document saved with tax, nothing changes; other countries never", () => {
  for (const [s, doc] of [[books(true), { vatAmount: 0 }], [books(false), { vatAmount: 5 }], [{ ...books(false), tax_regime: "AE" } as Setting, { vatAmount: 0 }], [{ ...books(false), tax_regime: "IN" } as Setting, { vatAmount: 0 }]] as const) {
    assert.equal(generalPrintSettings(s, doc).invoice_print_opts, s.invoice_print_opts);
  }
});

test("Invoice Design says why the tax ticks print nothing", () => {
  assert.equal((readFileSync(new URL("../routes/_authed/invoice-design.tsx", import.meta.url), "utf8").match(/\{noTax \? <p[^>]*>\{NO_TAX_NOTE\}<\/p> : null\}/g) || []).length, 2);
});
