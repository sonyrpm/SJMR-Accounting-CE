// Fix 856: the tax column of a quotation is headed VAT in a UAE company, never GST; India keeps GST, a General company its own tax name.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const settingsFor = (layout, regime, lang) => ({
  company_name: "Seller Co", address: "Sample City", vat_trn: "100000000000003", currency: regime === "IN" ? "INR" : "AED", tax_regime: regime, invoice_design: layout, invoice_lang: lang, invoice_text_size: "small",
  invoice_print_opts: JSON.stringify({ colVat: true, colVatPct: true }), general_tax: JSON.stringify({ country: "None", code: "ZZ", taxOn: true, taxName: "Sales tax", taxIdLabel: "Tax No", ratePct: 5 }),
});
const doc = (label) => ({ ...samplePrintDoc(), no: "QT-0001", vatRatePct: 5, taxLines: [{ label, amount: 5 }] });
const heads = (html) => [...html.matchAll(/<th[^>]*>(.*?)<\/th>/gs)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

test("quotation tax headings follow the country on every layout", async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix856-render-"));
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
  const { PrintSheet } = await import(pathToFileURL(join(dir, "sheet.mjs")).href);
  const draw = (kind, layout, regime, lang, label) => heads(renderToStaticMarkup(createElement(PrintSheet, { kind, settings: settingsFor(layout, regime, lang), doc: doc(label) })));
  const uae = INVOICE_LAYOUTS.filter((l) => !l.hidden && !l.india && !l.general).map((l) => l.id);
  assert.ok(uae.length >= 8, String(uae.length));
  for (const layout of uae) for (const lang of ["en", "ar", "both"]) for (const kind of ["quotation", "proforma"]) {
    const h = draw(kind, layout, "AE", lang, "VAT@5%").join(" | ");
    assert.doesNotMatch(h, /GST/, `${kind} ${layout} ${lang}: ${h}`);
    if (lang !== "ar") assert.match(h, /VAT/, `${kind} ${layout} ${lang}: ${h}`);
  }
  for (const l of INVOICE_LAYOUTS.filter((x) => x.general)) { const h = draw("quotation", l.id, "GEN", "en", "Sales tax").join(" | "); assert.match(h, /Sales tax/, h); assert.doesNotMatch(h, /GST/, h); }
  for (const l of INVOICE_LAYOUTS.filter((x) => x.india && !x.hidden)) { const h = draw("quotation", l.id, "IN", "en", "CGST 2.5%").join(" | "); assert.doesNotMatch(h, /VAT/, h); if (l.id !== "gst-tally") assert.match(h, /GST/i, h); } // the Standard layout has no tax column
});
