// Fix 641: General layouts are offered only to General companies; prints follow the company's tax setup; the Tax report group.
import assert from "node:assert/strict";
import test from "node:test";
import { asLayout, drawnLayout, ownGeneralLook, INVOICE_LAYOUTS, invoiceTableCols, isGeneralLayout, isNewCw, modernSheet, layoutAllowed, layoutForBooks, parsePrintOpts } from "./invoice-theme.ts";
import { generalPrintDoc, generalPrintSettings, printTaxIdLabel, printTaxName } from "./general-print.ts";
import { reportGroups } from "./report-catalog.ts";
import type { Setting } from "./types.ts";

const GEN = ["gen-classic", "gen-modern", "gen-elegant"];

test("General layouts only for General companies; their base sheet draws them", () => {
  assert.deepEqual(INVOICE_LAYOUTS.filter((l) => l.general).map((l) => l.id).slice(0, 3), GEN);
  for (const id of GEN) {
    assert.equal(layoutAllowed(id, false, true), true);
    assert.equal(layoutAllowed(id, false), false, "not for a UAE company");
    assert.equal(layoutAllowed(id, true), false, "not for an India company");
    assert.equal(isGeneralLayout(id), true);
  }
  assert.equal(layoutAllowed("tally", false, true), false, "UAE layouts are not offered to a General company");
  assert.equal(layoutAllowed("gst-tally", false, true), false);
  assert.equal(layoutForBooks("tally", false, true), "gen-classic", "a General company falls back to Classic");
  assert.equal(layoutForBooks("gen-modern", false, false), "tally", "a UAE company never prints a General layout");
  assert.equal(drawnLayout("gen-classic"), "newcw");
  assert.equal(drawnLayout("gen-modern"), "zoho");
  assert.equal(drawnLayout("gen-elegant"), "formal");
  assert.equal(drawnLayout("tally"), "tally");
  assert.equal(isNewCw("gen-classic"), true);
  // the column rules of the base apply (the design screen shows the same columns the print has)
  assert.deepEqual(invoiceTableCols("gen-classic", parsePrintOpts("{}")), invoiceTableCols("newcw", parsePrintOpts("{}")));
});

const base = { tax_regime: "GEN", invoice_lang: "both", invoice_title_en: "TAX INVOICE", invoice_print_opts: "{}", invoice_design: "gen-classic" } as unknown as Setting;
const setup = (taxOn: boolean) => JSON.stringify({ taxOn, taxName: "Sales tax", taxIdLabel: "TIN", countryName: "Kenya", countryCode: "KE", defaultRatePct: taxOn ? 16 : 0 });

test("prints: English only, own tax name, and a company with no tax hides the tax column and total, and its number unless shown on purpose", () => {
  const on = generalPrintSettings({ ...base, general_tax: setup(true) });
  assert.equal(on.invoice_lang, "en");
  assert.equal(on.invoice_title_en, "TAX INVOICE");
  assert.equal(printTaxName(on), "Sales tax");
  assert.equal(printTaxIdLabel(on), "TIN");
  const off = generalPrintSettings({ ...base, general_tax: setup(false) });
  assert.equal(off.invoice_title_en, "INVOICE");
  const opts = JSON.parse(off.invoice_print_opts);
  for (const k of ["colVat", "colVatPct", "showVatTotal", "showTaxable", "trn"]) assert.equal(opts[k], false, k);
  const chosen = generalPrintSettings({ ...base, general_tax: setup(false), invoice_print_opts: JSON.stringify({ showVatTotal: true, trn: true }) });
  assert.equal(JSON.parse(chosen.invoice_print_opts).trn, true, "a number shown on purpose is kept");
  assert.equal(JSON.parse(chosen.invoice_print_opts).showVatTotal, false, "there is no tax total without tax");
  assert.equal(generalPrintDoc({ ...base, general_tax: setup(false) }, { customerTrn: "P05" }).customerTrn, "");
  assert.equal(generalPrintDoc({ ...base, general_tax: setup(true) }, { customerTrn: "P05" }).customerTrn, "P05");
  const ae = { ...base, tax_regime: "AE" } as Setting;
  assert.equal(generalPrintSettings(ae), ae, "UAE settings pass unchanged");
  assert.equal(printTaxName(ae), "VAT");
  assert.equal(printTaxIdLabel(ae), null);
});

test("Reports: a General company with a tax has the Tax group; with no tax none; UAE and India keep theirs", () => {
  const ids = (tax: "vat" | "gst" | "gen" | "none") => reportGroups({ payroll: false, tax }).map((g) => g.id);
  assert.ok(ids("gen").includes("gen") && !ids("gen").includes("vat") && !ids("gen").includes("gst"));
  assert.ok(!ids("none").includes("gen"));
  assert.ok(ids("vat").includes("vat") && !ids("vat").includes("gen"));
});

test("CE Fix 23: nine more layouts for a General company, under neutral names; a company that never chose one keeps Classic", () => {
  const more = INVOICE_LAYOUTS.filter((l) => l.general && !ownGeneralLook(l.id));
  assert.deepEqual(more.map((l) => l.label), ["Standard", "Standard Plus", "Trade", "Trade Compact", "Trade Detail", "Trade Split", "Corporate", "Modern Lines", "Modern Number"]);
  assert.deepEqual(more.map((l) => drawnLayout(l.id)), ["tally", "tally2", "newcw", "newcw2", "newcw3", "newcw4", "zoho", "banded", "formal"]);
  for (const l of more) {
    assert.equal(layoutForBooks(asLayout(l.id), false, true), l.id);
    assert.equal(layoutForBooks(asLayout(l.id), false, false), "tally", "not for a UAE company");
    assert.equal(layoutForBooks(asLayout(l.id), true, false), "gst-sample1", "not for an India company");
    assert.ok(!/tally|zoho|cw|vat/i.test(`${l.label} ${l.hint}`), l.label);
  }
  // what the program saves by itself for a new company
  for (const saved of ["tally", "classic", "zoho", "newcw", "", undefined]) assert.equal(layoutForBooks(asLayout(saved), false, true), "gen-classic", String(saved));
  assert.deepEqual(["gen-lines", "gen-number", "gen-elegant"].map(modernSheet), ["lines", "number", null]);
});

test("CE Fix 23: Modern and Corporate print the registration number and the legal note too", () => {
  for (const layout of ["gen-modern", "gen-corporate", "gen-classic"]) {
    const out = generalPrintSettings({ tax_regime: "GEN", general_tax: "{}", invoice_design: layout, invoice_print_opts: "{}", general_print: JSON.stringify({ regLabel: "Company reg. no", regNo: "C-1", legalNote: "Note" }) } as unknown as Setting);
    const opts = JSON.parse(String(out.invoice_print_opts));
    assert.match(opts.pageExtras.footerText, /C-1/, layout);
    if (layout !== "gen-classic") assert.equal(opts.colPartNo, false, layout);
  }
});
