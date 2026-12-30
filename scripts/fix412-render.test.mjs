// Fix 412: the "before round off" row on every invoice layout (UAE and India GST), printed in a real browser.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.hidden);

function settingsFor(layout, policy, lang) {
  const india = layout.startsWith("gst-");
  return {
    company_name: "Seller Co", address: "Seller Road, Sample City", email: "seller@example.com", phone: "0000000000", vat_trn: india ? "00AAAAA0000A0Z0" : "100000000000003", state_code: "27",
    bank_details: "Sample Bank\nA/c 0000", logo_url: "", currency: india ? "INR" : "AED", tax_regime: india ? "IN" : "AE", invoice_design: layout, invoice_lang: lang, invoice_text_size: "small",
    round_off_policy: JSON.stringify({ master: true, ...policy }), invoice_print_opts: JSON.stringify({ expandTable: true }),
  };
}
function docWith(n) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1}`, unit: "Nos", quantity: 2, unitPrice: 190.49, amount: 380.98, vatAmount: 19.05, hsnCode: "998599", vatRate: 5 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Co", subtotal: 380.98 * n, discount: 0, vatAmount: 19.05 * n, totalBeforeRoundOff: 880.01, totalAmount: 880, roundOffAmount: -0.01, items,
    taxLines: [{ label: "CGST 2.5%", amount: 9.52 * n }, { label: "SGST 2.5%", amount: 9.53 * n }] };
}

test("the before-round-off row is short, on one line, hideable, and every layout still fits", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix412-render-"));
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
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const look = async (body, needle) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate((word) => {
      const text = document.body.innerText;
      // number of text lines the label takes: the distinct tops of the rectangles of its text
      let lines = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.textContent.indexOf(word);
        if (at < 0) continue;
        const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + word.length);
        lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
      }
      const sheets = [...document.querySelectorAll("article.invoice-a4, article.gst-sheet, .invoice-a4, .invoice-sheet")];
      return { text, lines, over: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollHeight > a.clientHeight + 2 || a.scrollWidth > a.clientWidth + 2).length, sheets: sheets.length,
        clipped: (() => { let c = 0; for (const items of document.querySelectorAll("article.gst-sheet .g-items")) { const ir = items.getBoundingClientRect(); for (const tr of items.querySelectorAll("tbody tr")) if (tr.getBoundingClientRect().bottom > ir.bottom + 3) c += 1; } return c; })() };
    }, needle);
  };
  for (const layout of LAYOUTS) {
    const id = layout.id;
    const india = Boolean(layout.india);
    const langs = india ? ["en"] : ["en", "ar", "both"];
    for (const lang of langs) {
      const render = (policy, n = 3) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(id, policy, lang), doc: docWith(n) }));
      const on = await look(render({}), lang === "ar" ? "قبل التقريب" : "Before Round Off");
      assert.ok(on.text.includes(lang === "ar" ? "قبل التقريب" : "Before Round Off"), `${id}/${lang}: the short label prints`);
      if (lang === "both") assert.ok(on.text.includes("قبل التقريب"), `${id}: both languages print`);
      assert.ok(!on.text.includes("Total before Round Off"), `${id}/${lang}: the old long label is gone`);
      assert.equal(on.lines, 1, `${id}/${lang}: the label stays on one line (${on.lines})`);
      assert.equal(on.over + on.clipped, 0, `${id}/${lang}: the sheet fits with the row`);
      const off = await look(render({ showBefore: false }), "Before Round Off");
      assert.ok(!off.text.includes("Before Round Off") && !off.text.includes("قبل التقريب"), `${id}/${lang}: the checkbox hides the row`);
      assert.ok(/Round Off/i.test(off.text) || /التقريب/.test(off.text), `${id}/${lang}: the round-off row itself stays`);
      const named = await look(render({ beforeLabel: "Sub total", beforeLabelAr: "المجموع" }), lang === "ar" ? "المجموع" : "Sub total");
      assert.ok(named.text.includes(lang === "ar" ? "المجموع" : "Sub total"), `${id}/${lang}: own name prints`);
    }
    // a long invoice with the row still fits (India pages are measured)
    if (india) {
      const long = await look(renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(id, {}, "en"), doc: docWith(45) })), "Before Round Off");
      assert.equal(long.over + long.clipped, 0, `${id}: a 45-line invoice with the row fits, no row hidden (${long.clipped})`);
    }
  }
});
