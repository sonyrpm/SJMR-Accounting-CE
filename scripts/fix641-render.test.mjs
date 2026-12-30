// Fix 641: the General (any country) layouts (CE Fix 23: twelve), printed in a real browser: own look, own tax name, no tax rows for a company
// with no tax, English only, and every page fits (3 and 40 lines, invoices and the other documents).
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OWN = ["gen-classic", "gen-modern", "gen-elegant"];
const SHEETS = { "gen-standard": "tally", "gen-standard-plus": "tally2", "gen-trade": "newcw", "gen-trade-compact": "newcw2", "gen-trade-detail": "newcw3", "gen-trade-split": "newcw4", "gen-corporate": "zoho", "gen-lines": "banded", "gen-number": "formal" };
const GEN = INVOICE_LAYOUTS.filter((l) => l.general).map((l) => l.id);
const TAX = { taxOn: true, taxName: "Sales tax", taxIdLabel: "TIN", countryName: "Kenya", countryCode: "KE", defaultRatePct: 16, parts: [], reverseCharge: false, inputRecovery: "yes", pricesIncl: false };
const NONE = { ...TAX, taxOn: false, defaultRatePct: 0 };

function settingsFor(layout, setup, opts = {}) {
  return {
    company_name: "Nairobi Traders", address: "Moi Avenue, Nairobi", email: "info@example.com", phone: "0700000000", vat_trn: "P051234567X",
    bank_details: "Sample Bank\nA/c 0000", logo_url: "", currency: "KES", tax_regime: "GEN", country_code: "GEN", general_tax: JSON.stringify(setup),
    invoice_design: layout, invoice_lang: "both", invoice_text_size: "small", invoice_title_en: "TAX INVOICE", invoice_print_opts: JSON.stringify({ expandTable: false, ...opts }),
  };
}
function docWith(n, taxed) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1}`, unit: "Nos", quantity: 2, unitPrice: 1250, amount: 2500, vatAmount: taxed ? 400 : 0, vatRate: taxed ? 16 : 0 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Ltd", customerTrn: "P059999999Z", subtotal: 2500 * n, discount: 0, vatAmount: (taxed ? 400 : 0) * n, vatRatePct: taxed ? 16 : 0, totalAmount: (taxed ? 2900 : 2500) * n, items, taxLines: [] };
}

test("General layouts: own look, own tax name, no tax rows without tax, English only, every page fits", { skip: BROWSER_SKIP }, async (t) => {
  assert.deepEqual(GEN, [...OWN, ...Object.keys(SHEETS)]);
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix641-render-"));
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
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  await page.emulateMedia({ media: "print" });
  const look = async (body) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const pages = [...document.querySelectorAll("article.invoice-page")];
      return {
        text: document.body.innerText,
        classes: pages.map((p) => p.className),
        arabic: document.querySelectorAll(".invoice-ar").length,
        over: pages.filter((a) => a.scrollHeight > a.clientHeight + 2 || a.scrollWidth > a.clientWidth + 2).length,
        pages: pages.length,
      };
    });
  };
  const shots = process.env.SJMR_SHOTS;
  for (const id of GEN) {
    for (const kind of ["invoice", "quotation", "proforma", "credit-note", "delivery-note", "purchase", "purchase-order"]) {
      for (const [setup, taxed] of [[TAX, true], [NONE, false]]) {
        for (const n of [3, 40]) {
          const settings = settingsFor(id, setup);
          const doc = docWith(n, taxed);
          const html = renderToStaticMarkup(createElement(PrintSheet, { kind, settings, doc }));
          const r = await look(html);
          const what = `${id}/${kind}/${taxed ? "tax" : "no tax"}/${n}`;
          if (shots && n === 3 && kind === "invoice") await page.screenshot({ path: join(shots, `${id}-${taxed ? "tax" : "notax"}.png`), fullPage: true });
          if (OWN.includes(id)) assert.ok(r.classes.every((c) => c.includes(`gen-look ${id}`)), `${what}: own look`);
          else assert.ok(r.classes.every((c) => c.split(" ").includes(`layout-${SHEETS[id]}`) && !c.includes("gen-look")), `${what}: drawn by the ${SHEETS[id]} sheet: ${r.classes[0]}`);
          assert.equal(r.arabic, 0, `${what}: English only`);
          assert.equal(r.over, 0, `${what}: nothing runs off a page`);
          assert.equal(r.pages, planPrintPages(kind, settings, doc).length, `${what}: pages as planned`);
          assert.ok(!/\bVAT\b/.test(r.text), `${what}: no VAT wording: ${(r.text.match(/.{0,40}\bVAT\b.{0,40}/g) || []).join(" | ")}`);
          if (taxed && kind === "invoice") {
            assert.match(r.text, /Sales tax 16%/, `${what}: own tax name and rate`);
            assert.match(r.text, /TIN/, `${what}: own tax number label`);
          }
          if (!taxed) {
            assert.ok(!/Sales tax/.test(r.text), `${what}: no tax rows`);
            assert.ok(!/\bTIN\b/.test(r.text), `${what}: no tax number`);
            if (kind === "invoice") assert.match(r.text, /\bINVOICE\b/, `${what}: titled Invoice`);
            if (kind === "invoice") assert.ok(!/TAX INVOICE/.test(r.text), `${what}: not Tax invoice`);
          }
        }
      }
    }
    // Fix 954: several rates, a levy and a line without tax: each line its own percent, one row per tax, the reason under the line
    for (const kind of ["invoice", "proforma", "quotation", "credit-note", "purchase", "purchase-order"]) {
      for (const n of [3, 40]) {
        const base = docWith(n, true);
        const items = base.items.map((it, i) => (i % 3 === 0 ? { ...it, vatAmount: 575, vatRate: 16 } : i % 3 === 1 ? { ...it, vatAmount: 375, vatRate: 8 } : { ...it, vatAmount: 0, vatRate: null, extraDesc: "Exempt: Medical goods" }));
        const of = (f) => items.reduce((a, it, i) => a + f(it, i), 0);
        const rows = [{ label: "Sales tax 16%", amount: of((_, i) => (i % 3 === 0 ? 400 : 0)) }, { label: "Sales tax 8%", amount: of((_, i) => (i % 3 === 1 ? 200 : 0)) }, { label: "Health levy", amount: of((_, i) => (i % 3 === 2 ? 0 : 100)) }, { label: "Education levy", amount: of((_, i) => (i % 3 === 2 ? 0 : 75)) }];
        const vat = rows.reduce((a, r) => a + r.amount, 0);
        const doc = { ...base, items, taxLines: rows, taxHead: "Tax", vatAmount: vat, totalAmount: 2500 * n + vat };
        const settings = settingsFor(id, TAX, { colVat: true, colVatPct: true });
        const r = await look(renderToStaticMarkup(createElement(PrintSheet, { kind, settings, doc })));
        const what = `${id}/${kind}/several taxes/${n}`;
        if (shots && n === 3 && kind === "invoice") await page.screenshot({ path: join(shots, `${id}-several.png`), fullPage: true });
        for (const row of rows) assert.match(r.text, new RegExp(row.label), `${what}: ${row.label}`);
        assert.match(r.text, /16%[\s\S]*8%/, what);
        assert.match(r.text, /Exempt: Medical goods/, what);
        assert.equal(r.over, 0, `${what}: nothing runs off a page`);
        assert.equal(r.pages, planPrintPages(kind, settings, doc).length, `${what}: pages as planned`);
      }
    }
    // CE Fix 23: the hardest General invoice: 3 decimals, Arabic on, a discount, a rounding, five taxes with long names, a customer who pays
    // no tax (certificate under the last line) and the registration number and legal note in the footer of every page
    for (const n of [1, 12, 30]) {
      const base = docWith(n, true);
      const taxes = [["Value added tax 16%", 120.125], ["Value added tax 8%", 60.5], ["National health insurance levy", 12.375], ["Education trust fund levy", 9.005], ["Tourism development levy", 3.25]].map(([label, amount]) => ({ label, amount }));
      const items = base.items.map((it, i) => (i === n - 1 ? { ...it, extraDesc: "No tax: certificate EX-2026-00417, valid until 31/12/2027" } : it));
      const vat = taxes.reduce((a, r) => a + r.amount, 0);
      const doc = { ...base, items, taxLines: taxes, taxHead: "Tax", discount: 25.125, roundOffAmount: 0.01, vatAmount: vat, totalAmount: 2500 * n - 25.125 + vat + 0.01 };
      const settings = { ...settingsFor(id, TAX, { colVat: true, colVatPct: true }), general_arabic: true, currency: "KWD", currency_decimals: 3, invoice_decimals: 3, sales_discount_enable: true,
        general_print: JSON.stringify({ dateFormat: "dmon", regLabel: "Company registration", regNo: "CR-449120", legalNote: "Goods stay ours until they are paid in full.", isoOnTotal: true }) };
      const r = await look(renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings, doc })));
      const what = `${id}/hard case/${n}`;
      if (shots && n === 12) await page.screenshot({ path: join(shots, `${id}-hard.png`), fullPage: true });
      for (const row of taxes) assert.ok(r.text.includes(row.label), `${what}: ${row.label}`);
      assert.match(r.text, /120\.125/, `${what}: three decimals`);
      assert.match(r.text, /certificate EX-2026-00417/, what);
      assert.match(r.text, /CR-449120/, `${what}: registration number`);
      assert.ok(r.arabic > 0, `${what}: Arabic when it is switched on`);
      assert.equal(r.over, 0, `${what}: nothing runs off a page`);
      assert.equal(r.pages, planPrintPages("invoice", settings, doc).length, `${what}: pages as planned`);
    }
    // CE Fix 23: with the heading style every new company starts with, the tax heading is not cut (it used to print "VAT 1…")
    for (const [taxName, rate] of [["VAT", 15], ["Sales tax", 16], ["GST/HST", 13]]) for (const size of ["small", "medium", "large"]) {
      const doc = { ...docWith(3, true), vatRatePct: rate };
      const settings = { ...settingsFor(id, { ...TAX, taxName }, { colVat: true, colVatPct: size === "large" }), invoice_header_override: true, invoice_header_pt: 10, invoice_header_pad: 2, invoice_text_size: size };
      const r = await look(renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings, doc })));
      const cut = await page.evaluate(() => [...document.querySelectorAll("article.invoice-page thead th")].filter((th) => {
        const range = document.createRange(); range.selectNodeContents(th); const style = getComputedStyle(th);
        return range.getBoundingClientRect().width > th.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) + 0.05;
      }).map((th) => th.textContent));
      assert.deepEqual(cut, [], `${id}/${taxName}/${size}: headings cut`);
      assert.equal(r.over, 0, `${id}/${taxName}/${size}: nothing runs off a page`);
    }
    // the hide switches still work with the tax on
    const hidden = await look(renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(id, TAX, { colVat: false, colVatPct: false, showVatTotal: false }), doc: docWith(3, true) })));
    assert.ok(!/Sales tax 16%/.test(hidden.text), `${id}: tax total row hidden by the switch`);
    // a General layout is never used by a UAE company (it falls back to Tally VAT)
    const ae = await look(renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: { ...settingsFor(id, TAX), tax_regime: "AE", general_tax: "" }, doc: docWith(3, true) })));
    assert.ok(ae.classes.every((c) => c.split(" ").includes("layout-tally") && !c.includes("gen-look")), `${id}: not for a UAE company`);
  }
});
