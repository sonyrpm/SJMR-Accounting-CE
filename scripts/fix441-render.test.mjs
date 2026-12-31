// Fix 441: a document type prints with its own design (switch on) or the tax invoice design (off), rendered for real.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("Fix 441: quotation / credit note print with their chosen layout and its saved design; off = the invoice design", async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix441-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plugin = {
    name: "raw-css",
    resolveId(source, importer) { if (source.endsWith(".css") || source.endsWith(".css?raw")) return join(dirname(importer), source); },
    load(id) {
      if (id.endsWith(".css")) return { code: "", moduleType: "js" };
      if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" };
    },
  };
  const bundle = await rolldown({ plugins: [plugin], input: join(ROOT, "src/components/print-sheet.tsx"), platform: "node", resolve: { alias: { "@": join(ROOT, "src") } }, external: ["react", "react/jsx-runtime"], logLevel: "silent" });
  await bundle.write({ file: join(dir, "sheet.mjs"), format: "esm" });
  await bundle.close();
  const { PrintSheet, planPrintPages } = await import(pathToFileURL(join(dir, "sheet.mjs")).href);
  const settings = (docLayouts) => ({
    company_name: "Seller Co", address: "Seller Road", currency: "AED", tax_regime: "AE", vat_trn: "100000000000003", invoice_design: "tally", invoice_lang: "en", invoice_accent: "#0e7c7b",
    invoice_print_opts: JSON.stringify({ expandTable: true }),
    invoice_layout_profiles: JSON.stringify({ zoho: { invoice_accent: "#aa0000", invoice_print_opts: JSON.stringify({ expandTable: false }) } }),
    invoice_doc_layouts: docLayouts === undefined ? "" : JSON.stringify(docLayouts),
  });
  const doc = { ...samplePrintDoc("short"), no: "Q-0001" };
  const html = (kind, x) => renderToStaticMarkup(createElement(PrintSheet, { kind, settings: settings(x), doc }));
  const on = { on: true, map: { quotation: "zoho" } };
  // off (or not chosen): byte-identical to the settings without the new value
  assert.equal(html("quotation", { on: false, map: { quotation: "zoho" } }), html("quotation", undefined));
  assert.equal(html("invoice", on), html("invoice", undefined), "the tax invoice keeps its design");
  assert.equal(html("credit-note", on), html("credit-note", undefined), "a type without a choice keeps the invoice design");
  // on: the quotation uses Corporate with Corporate's own saved colour and options
  const q = html("quotation", on);
  assert.match(q, /layout-zoho/);
  assert.doesNotMatch(q, /layout-tally /);
  assert.match(q, /--inv-accent:#aa0000/);
  assert.doesNotMatch(q, /expand-table/, "Corporate's own saved option (not expanded)");
  assert.match(html("quotation", undefined), /layout-tally/);
  // the page plan uses the same design as the sheet
  assert.equal(planPrintPages("quotation", settings(on), doc).length, (q.match(/data-page-count="(\d+)"/) || [])[1] * 1);
});
