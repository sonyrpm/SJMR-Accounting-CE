/**
 * Fix 483: the Arabic header of the printed HSN / HS-code column is "رمز HS", not the longer
 * "رمز النظام المنسق". English stays "HS Code". India GST sheets use the English "HSN/SAC" heading
 * and do not use this Arabic label.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXTRA_COL_SOURCES, INVOICE_LAYOUTS } from "./invoice-theme.ts";
import { toSheet } from "./print-doc.ts";
import type { Setting } from "./types.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UAE_LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.india).map((l) => l.id);
const OLD_AR = "رمز النظام المنسق";
const NEW_AR = "رمز HS";

function aeSettings(over: Record<string, unknown> = {}) {
  return {
    id: "company",
    company_name: "Al Noor Trading LLC",
    address: "Sharjah, UAE",
    email: "sales@alnoor.example",
    phone: "0500000000",
    vat_trn: "100234567890003",
    currency: "AED",
    tax_regime: "AE",
    einvoice_enabled: true,
    invoice_design: "zoho",
    invoice_lang: "ar",
    invoice_text_size: "small",
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "hs" }),
    ...over,
  } as unknown as Setting;
}

function fzDoc() {
  return toSheet("invoice", {
    invoiceNo: "FZ-INV/2026/0049",
    invoiceDate: "2026-11-25",
    customerName: "Noor Electronics",
    subtotal: 10.1,
    vatAmount: 0.51,
    totalAmount: 10.61,
    vatKind: "STANDARD",
    items: [{
      description: "USB-C Cable 1m",
      extraDesc: "",
      hsnCode: "480256",
      unit: "PCS",
      quantity: 1,
      unitPrice: 10.1,
      amount: 10.1,
      vatAmount: 0.51,
      vatRate: 5,
    }],
  });
}

test("Fix 483: the HS extra-column catalog keeps English 'HS Code' and uses Arabic 'رمز HS'", () => {
  const hs = EXTRA_COL_SOURCES.find((x) => x.id === "hs");
  assert.ok(hs);
  assert.equal(hs!.en, "HS Code");
  assert.equal(hs!.ar, NEW_AR);
  assert.notEqual(hs!.ar, OLD_AR);
  const theme = fs.readFileSync(path.join(ROOT, "src/lib/invoice-theme.ts"), "utf8");
  assert.doesNotMatch(theme, new RegExp(OLD_AR));
  assert.match(theme, /ar: "رمز HS"/);
});

test("Fix 483: printed Classic sheets show 'رمز HS' (not the old heading) in Arabic and both-language invoices", async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");

  const dir = fs.mkdtempSync(path.join(ROOT, ".fix483-print-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plugin = {
    name: "raw-css",
    resolveId(source: string, importer?: string) {
      if (importer && (source.endsWith(".css") || source.endsWith(".css?raw"))) return path.join(path.dirname(importer), source);
      return null;
    },
    load(id: string) {
      if (id.endsWith(".css")) return { code: "", moduleType: "js" as const };
      if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(fs.readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" as const };
      return null;
    },
  };
  const bundle = await rolldown({
    plugins: [plugin],
    input: path.join(ROOT, "src/components/print-sheet.tsx"),
    platform: "node",
    resolve: { alias: { "@": path.join(ROOT, "src") } },
    external: ["react", "react/jsx-runtime"],
    logLevel: "silent",
  });
  await bundle.write({ file: path.join(dir, "sheet.mjs"), format: "esm" });
  await bundle.close();
  const { PrintSheet } = await import(pathToFileURL(path.join(dir, "sheet.mjs")).href);
  const render = (settings: Setting) =>
    renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings, doc: fzDoc() }));

  // Arabic only, and both languages, on every Classic UAE layout (forced HS column via e-invoicing)
  for (const lang of ["ar", "both"] as const) {
    for (const layout of UAE_LAYOUTS) {
      const html = render(aeSettings({ invoice_design: layout, invoice_lang: lang, einvoice_enabled: true, invoice_print_opts: "{}" }));
      assert.match(html, /رمز HS/, `${layout}/${lang}: short Arabic heading`);
      assert.doesNotMatch(html, new RegExp(OLD_AR), `${layout}/${lang}: old Arabic heading is gone`);
      if (lang === "both") assert.match(html, /HS Code/, `${layout}: English heading stays`);
      if (lang === "ar") assert.doesNotMatch(html, />HS Code</, `${layout}/ar: English heading is not used as the Arabic-only label`);
    }
  }

  // Fix 440 user-chosen HS column, e-invoicing off, still uses the short Arabic heading
  const userCol = render(aeSettings({
    invoice_design: "zoho",
    invoice_lang: "ar",
    einvoice_enabled: false,
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "hs" }),
  }));
  assert.match(userCol, /رمز HS/);
  assert.doesNotMatch(userCol, new RegExp(OLD_AR));
  assert.match(userCol, /480256/);
});
