import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { docLayoutFor, parseDocLayouts, settingsForKind, stringifyDocLayouts } from "./doc-layouts.ts";
import type { Setting } from "./types.ts";

const base = {
  invoice_design: "tally",
  tax_regime: "AE",
  invoice_accent: "#111111",
  company_name: "Seller Co",
  invoice_layout_profiles: JSON.stringify({ zoho: { invoice_accent: "#ff0000", invoice_lang: "en" } }),
} as unknown as Setting;

test("Fix 441: off by default; a saved choice without the switch changes nothing", () => {
  assert.deepEqual(parseDocLayouts(""), { on: false, map: {} });
  assert.deepEqual(parseDocLayouts("{bad"), { on: false, map: {} });
  const s = { ...base, invoice_doc_layouts: stringifyDocLayouts({ on: false, map: { quotation: "zoho" } }) } as Setting;
  assert.equal(settingsForKind("quotation", s, false), s, "the very same settings object = prints as before");
});

test("Fix 441: switched on, a document type prints with its layout and that layout's own saved design; company data stays", () => {
  const s = { ...base, invoice_doc_layouts: stringifyDocLayouts({ on: true, map: { quotation: "zoho", "credit-note": "tally" } }) } as Setting;
  const q = settingsForKind("quotation", s, false);
  assert.equal(q.invoice_design, "zoho");
  assert.equal(q.invoice_accent, "#ff0000", "the layout's own saved colour");
  assert.equal(q.company_name, "Seller Co");
  assert.equal(settingsForKind("invoice", s, false), s, "the tax invoice keeps its own design");
  assert.equal(settingsForKind("credit-note", s, false), s, "same layout as the invoice = no change");
  assert.equal(settingsForKind("proforma", s, false), s, "not chosen = same as the tax invoice");
  assert.equal(settingsForKind(q.invoice_design === "zoho" ? "quotation" : "x", q, false).invoice_design, "zoho", "applying twice gives the same result");
});

test("Fix 441: a layout of the other country is never used, unknown names are dropped", () => {
  const s = { ...base, invoice_doc_layouts: stringifyDocLayouts({ on: true, map: { quotation: "gst-tally" } }) } as Setting;
  assert.equal(docLayoutFor("quotation", s, false), null, "UAE books never print an India GST layout");
  assert.deepEqual(parseDocLayouts(JSON.stringify({ on: true, map: { quotation: "nope", receipt: "zoho" } })).map, {});
});

test("Fix 441: wired into the print sheet, page plan, save, screen; letterhead removes an empty company box", () => {
  const sheet = readFileSync("src/components/print-sheet.tsx", "utf8");
  assert.match(sheet, /const settings = generalPrintSettings\(settingsForKind\(kind, companySettings,/);
  assert.match(sheet, /const printSettings = generalPrintSettings\(settingsForKind\(rawProps\.kind, rawProps\.settings,/);
  assert.match(readFileSync("src/lib/server/masters.ts", "utf8"), /stringifyDocLayouts\(parseDocLayouts\(data\.invoice_doc_layouts\)\)/);
  assert.match(readFileSync("migrations/0119_invoice_doc_layouts.sql", "utf8"), /invoice_doc_layouts text not null default ''/);
  assert.match(readFileSync("src/lib/books-repair.ts", "utf8"), /invoice_doc_layouts text not null default ''/);
  const design = readFileSync("src/routes/_authed/invoice-design.tsx", "utf8");
  assert.match(design, /<DocLayoutsCard/);
  assert.match(design, /if \(previewKind === "invoice"\) return realOn && realDoc \? realDoc : sampleDoc;/);
  assert.match(readFileSync("src/styles.css", "utf8"), /\.px-letterhead \.invoice-head:not\(:has\(\.invoice-title-block\)\) \{\n {2}display: none !important;/);
});
