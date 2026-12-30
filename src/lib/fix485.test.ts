/**
 * Fix 485: the printed extra column (HS code, item code, Arabic name, remarks) auto-fits like the
 * number columns, on every Classic UAE layout. Freed width goes to Description. Long values wrap
 * and are capped.
 */
import test from "node:test";
import { BROWSER_SKIP } from "../../scripts/browser-available.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, invoiceTableCols, parsePrintOpts } from "./invoice-theme.ts";
import { capNeedEm } from "./fit-columns.ts";
import { EXTRA_FIT_MAX_PCT, extraCellText, extraHeadLabels, extraHeadingEm, extraTextEm } from "./print-extra-fit.ts";
import { toSheet } from "./print-doc.ts";
import type { Setting } from "./types.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UAE_LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.india && !l.general).map((l) => l.id);

function aeSettings(over: Record<string, unknown> = {}) {
  return {
    id: "company",
    company_name: "Al Noor Trading LLC",
    address: "Sharjah, UAE",
    currency: "AED",
    tax_regime: "AE",
    einvoice_enabled: true,
    invoice_design: "zoho",
    invoice_lang: "both",
    invoice_text_size: "small",
    invoice_print_opts: JSON.stringify({
      extraColOn: true,
      extraColSource: "hs",
      fitNumbers: true,
      expandTable: true,
      colQty: true,
      colUnitPrice: true,
      colAmount: true,
      colVat: true,
    }),
    ...over,
  } as unknown as Setting;
}

function hsDoc(over: Record<string, unknown> = {}) {
  return toSheet("invoice", {
    invoiceNo: "FZ-INV/2026/0051",
    invoiceDate: "2026-11-25",
    customerName: "Noor Electronics",
    subtotal: 60.6,
    vatAmount: 3.03,
    totalAmount: 63.63,
    items: [
      { description: "USB-C Cable 1m", hsnCode: "480256", nameAr: "كابل يو اس بي", code: "CABLE-01", quantity: 2, unit: "PCS", unitPrice: 10.1, amount: 20.2, vatAmount: 1.01, vatRate: 5 },
      { description: "HDMI Cable 2m", hsnCode: "854442", nameAr: "كابل اتش دي ام اي طويل جدا للاختبار", code: "HDMI-02", quantity: 1, unit: "PCS", unitPrice: 20.2, amount: 20.2, vatAmount: 1.01, vatRate: 5 },
      { description: "USB Hub 4-port", hsnCode: "847180", nameAr: "موزع", code: "HUB-03", quantity: 2, unit: "PCS", unitPrice: 10.1, amount: 20.2, vatAmount: 1.01, vatRate: 5 },
    ],
    ...over,
  });
}

test("Fix 485: extra-column helpers read the cell, the heading language, and cap long text", () => {
  const line = { hsnCode: "480256", nameAr: "اسم", code: "AB-1" };
  assert.equal(extraCellText(line, "hs"), "480256");
  assert.equal(extraCellText(line, "code"), "AB-1");
  assert.equal(extraCellText(line, "nameAr"), "اسم");
  assert.equal(extraCellText(line, "blank"), "");
  const hs = extraHeadLabels(parsePrintOpts(JSON.stringify({ extraColSource: "hs" })));
  assert.equal(hs.en, "HS Code");
  assert.equal(hs.ar, "رمز HS");
  const en = extraHeadingEm("HS Code", "رمز HS", "en");
  const ar = extraHeadingEm("HS Code", "رمز HS", "ar");
  const both = extraHeadingEm("HS Code", "رمز HS", "both");
  assert.ok(en > 0 && ar > 0);
  assert.ok(en > ar, "English 'HS Code' is wider than 'رمز HS'");
  assert.ok(both >= en, "both-language heading is at least the English line including the slash");
  assert.ok(extraTextEm("480256") < extraTextEm("HS Code", true));
  const capped = capNeedEm(80, { fontPt: 9, tableMm: 188, maxPct: EXTRA_FIT_MAX_PCT, headEm: 5 });
  assert.ok(capped < 80);
  assert.ok(capped > 0);
  assert.equal(capNeedEm(2, { fontPt: 9, tableMm: 188, maxPct: EXTRA_FIT_MAX_PCT, headEm: 5 }), 2);
  assert.equal(UAE_LAYOUTS.length, 11);
  assert.deepEqual(UAE_LAYOUTS, ["tally", "tally2", "zoho", "arabic", "newcw", "boxed", "newcw2", "newcw3", "newcw4", "banded", "formal"]);
});

test("Fix 485: every Classic UAE layout shrinks the HS column to the heading/data and gives the space to Description", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { chromium } = await import("playwright");

  const dir = fs.mkdtempSync(path.join(ROOT, ".fix485-print-"));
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
  const { PrintSheet, fittedColumns, layoutBaseWidths, layoutFor: _ignore } = await import(pathToFileURL(path.join(dir, "sheet.mjs")).href);
  void _ignore;

  const doc = hsDoc();
  const rows: { layout: string; baseExtra: number; fitExtra: number; baseDesc: number; fitDesc: number }[] = [];

  for (const layout of UAE_LAYOUTS) {
    const settings = aeSettings({ invoice_design: layout });
    const opts = parsePrintOpts(settings.invoice_print_opts);
    const cols = invoiceTableCols(layout, opts, { voucher: false, hideQty: false, deliveryNote: false });
    assert.ok(cols.includes("extra"), `${layout}: extra column is on`);
    const base = layoutBaseWidths(layout, cols, opts, settings) as Record<string, number>;
    const fit = fittedColumns("invoice", settings, doc);
    assert.ok(fit && fit.changed, `${layout}: extra column changes the fitted widths`);
    assert.ok(fit.widths.extra <= base.extra, `${layout}: extra does not grow from ${base.extra} to ${fit.widths.extra}`);
    assert.ok(fit.widths.desc >= base.desc, `${layout}: Description does not shrink from ${base.desc} to ${fit.widths.desc}`);
    assert.ok(fit.widths.extra <= EXTRA_FIT_MAX_PCT, `${layout}: extra stays within the cap`);
    // Layouts whose base is clearly wider than a 6-digit HS heading must shrink and give the room to Description.
    if (base.extra >= 10.5) {
      assert.ok(fit.widths.extra < base.extra, `${layout}: extra shrinks from ${base.extra} to ${fit.widths.extra}`);
      assert.ok(fit.widths.desc > base.desc, `${layout}: Description grows from ${base.desc} to ${fit.widths.desc}`);
    }
    rows.push({ layout, baseExtra: base.extra, fitExtra: fit.widths.extra, baseDesc: base.desc, fitDesc: fit.widths.desc });
  }

  console.log(
    "Fix 485 per-layout HS column (percent of table):\n" +
      ["layout".padEnd(10), "extra before", "extra after", "desc before", "desc after"].join("  ") +
      "\n" +
      rows
        .map((r) =>
          [r.layout.padEnd(10), String(r.baseExtra.toFixed(1)).padStart(12), String(r.fitExtra.toFixed(1)).padStart(11), String(r.baseDesc.toFixed(1)).padStart(11), String(r.fitDesc.toFixed(1)).padStart(10)].join("  "),
        )
        .join("\n"),
  );

  // Off "widen numbers" still shrinks only the extra column
  const noNums = aeSettings({
    invoice_design: "tally",
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "hs", fitNumbers: false }),
  });
  const noNumCols = invoiceTableCols("tally", parsePrintOpts(noNums.invoice_print_opts), { voucher: false, hideQty: false, deliveryNote: false });
  const noNumBase = layoutBaseWidths("tally", noNumCols, parsePrintOpts(noNums.invoice_print_opts), noNums) as Record<string, number>;
  const noNumFit = fittedColumns("invoice", noNums, doc);
  assert.ok(noNumFit && noNumFit.widths.extra < noNumBase.extra, "extra still shrinks when fitNumbers is off");
  assert.equal(noNumFit.widths.qty, noNumBase.qty, "Qty stays at the layout width when fitNumbers is off");
  assert.equal(noNumFit.widths.amount, noNumBase.amount);

  // Without the extra column, today's number-column fit is unchanged (no "extra" key)
  const plain = aeSettings({
    invoice_design: "zoho",
    einvoice_enabled: false,
    invoice_print_opts: JSON.stringify({ extraColOn: false, fitNumbers: true }),
  });
  const plainFit = fittedColumns("invoice", plain, doc);
  if (plainFit) assert.equal(plainFit.widths.extra, undefined);

  // Long Arabic name is capped; item code still shrinks
  const arSettings = aeSettings({
    invoice_design: "zoho",
    invoice_lang: "en",
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "nameAr", fitNumbers: true }),
  });
  const long = hsDoc({
    items: [{
      description: "USB-C Cable 1m",
      nameAr: "اسم عربي طويل جدا جدا جدا جدا جدا جدا جدا جدا جدا جدا جدا للاختبار على العمود",
      quantity: 1, unitPrice: 10.1, amount: 10.1, vatAmount: 0.51, vatRate: 5,
    }],
  });
  const arFit = fittedColumns("invoice", arSettings, long);
  assert.ok(arFit);
  assert.ok(arFit.widths.extra <= EXTRA_FIT_MAX_PCT, `Arabic name cap: ${arFit.widths.extra}`);

  const codeSettings = aeSettings({
    invoice_design: "boxed",
    invoice_lang: "en",
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "code", fitNumbers: true }),
  });
  const codeFit = fittedColumns("invoice", codeSettings, doc);
  const codeBase = layoutBaseWidths("boxed", invoiceTableCols("boxed", parsePrintOpts(codeSettings.invoice_print_opts), { voucher: false, hideQty: false, deliveryNote: false }), parsePrintOpts(codeSettings.invoice_print_opts), codeSettings) as Record<string, number>;
  assert.ok(codeFit && codeFit.widths.extra < codeBase.extra, "item code column shrinks");

  // Printed sheet: every layout shows the HS code, uses a narrower extra <col>, and the cell does not overflow
  const css = fs.readFileSync(path.join(ROOT, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const pageHtml = (html: string) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${html}</body></html>`;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  await page.emulateMedia({ media: "print" });

  for (const layout of UAE_LAYOUTS) {
    const settings = aeSettings({ invoice_design: layout });
    const html = renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings, doc }));
    assert.match(html, /480256/, `${layout}: HS code printed`);
    assert.match(html, /col-extra/, `${layout}: extra col is in the table`);
    await page.setContent(pageHtml(html));
    await page.evaluate(() => document.fonts.ready);
    const info = await page.evaluate(() => {
      const col = document.querySelector(".invoice-a4-table col.col-extra") as HTMLElement | null;
      const ths = [...document.querySelectorAll(".invoice-a4-table thead th")];
      const hsTh = ths.find((th) => /HS Code|رمز HS/i.test(th.textContent || ""));
      const tds = [...document.querySelectorAll(".invoice-a4-table td.extra-cell")];
      const overflow = tds.some((td) => td.scrollWidth > td.clientWidth + 1);
      return { width: col?.style.width || "", hasHead: Boolean(hsTh), cells: tds.map((td) => (td.textContent || "").trim()), overflow };
    });
    assert.match(info.width, /%/, `${layout}: extra col has an explicit fitted width (${info.width})`);
    const pct = Number.parseFloat(info.width);
    const base = rows.find((r) => r.layout === layout)!;
    assert.ok(pct <= base.fitExtra + 0.05, `${layout}: printed width ${pct} matches fit ${base.fitExtra}`);
    assert.ok(pct <= base.baseExtra, `${layout}: printed extra ${pct} is not wider than base ${base.baseExtra}`);
    if (base.baseExtra >= 10.5) {
      assert.ok(pct < base.baseExtra, `${layout}: printed extra ${pct} shrinks from base ${base.baseExtra}`);
    }
    assert.deepEqual(info.cells, ["480256", "854442", "847180"], `${layout}: HS values`);
    assert.equal(info.overflow, false, `${layout}: HS cells do not overflow`);
    assert.equal(info.hasHead, true, `${layout}: HS heading is present`);
  }
});
