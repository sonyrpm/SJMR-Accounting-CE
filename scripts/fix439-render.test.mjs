// Fix 439: fonts, footer line, margins / letterhead paper on every invoice layout (UAE and India GST), printed in a real browser.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.hidden);
const ALL_ON = {
  fonts: true, fontHead: "georgia", fontBody: "verdana", fontNum: "courier",
  footer: true, footerText: "Thank you for your business", pageNo: true,
  margins: true, topMm: 20, bottomMm: 15, leftMm: 10, rightMm: 8, letterhead: true,
};
const ALL_OFF = { ...ALL_ON, fonts: false, footer: false, margins: false };

function settingsFor(layout, pageExtras) {
  const india = layout.startsWith("gst-");
  return {
    company_name: "Seller Co", address: "Seller Road, Sample City", email: "seller@example.com", phone: "0000000000", vat_trn: india ? "00AAAAA0000A0Z0" : "100000000000003", state_code: "27",
    bank_details: "Sample Bank\nA/c 0000", logo_url: "", currency: india ? "INR" : "AED", tax_regime: india ? "IN" : "AE", invoice_design: layout, invoice_lang: "en", invoice_text_size: "small",
    invoice_print_opts: JSON.stringify(pageExtras === undefined ? { expandTable: true } : { expandTable: true, pageExtras }),
  };
}
function docWith(n) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1} with a longer description that wraps`, unit: "Nos", quantity: 2, unitPrice: 190.49, amount: 380.98, vatAmount: 19.05, hsnCode: "998599", vatRate: 5 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Co", subtotal: 380.98 * n, discount: 0, vatAmount: 19.05 * n, totalAmount: 400.03 * n, items,
    taxLines: [{ label: "CGST 2.5%", amount: 9.52 * n }, { label: "SGST 2.5%", amount: 9.53 * n }] };
}

test("Fix 439: every layout prints the same with the switches off, and with them on the page fits, the footer and margins show", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix439-render-"));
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
  const render = (id, x, n) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(id, x), doc: docWith(n) }));
  const look = async (body) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const mm = 96 / 25.4;
      const pages = [...document.querySelectorAll("article.invoice-page")];
      return pages.map((a) => {
        const ar = a.getBoundingClientRect();
        const foot = a.querySelector(".px-footer");
        const fr = foot ? foot.getBoundingClientRect() : null;
        // lowest bottom of the page content (absolute marks such as the stamp, the page number and the footer itself do not count)
        let low = 0;
        let lowEl = "";
        for (const el of a.querySelectorAll("*")) {
          if (el.closest(".px-footer")) continue;
          const pos = getComputedStyle(el).position;
          if (pos === "absolute" || pos === "fixed") continue;
          if (el.closest("[style*='position: absolute'], .invoice-sheet-page, .invoice-copy-mark, .received-stamp")) continue;
          const r = el.getBoundingClientRect();
          if (r.width && r.height && r.bottom > low) { low = r.bottom; lowEl = `${el.tagName}.${el.className}`.slice(0, 80); }
        }
        let clipped = 0;
        for (const items of a.querySelectorAll(".g-items")) { const ir = items.getBoundingClientRect(); for (const tr of items.querySelectorAll("tbody tr")) if (tr.getBoundingClientRect().bottom > ir.bottom + 3) clipped += 1; }
        const table = a.querySelector(".invoice-a4-table, .g-frame");
        const tr = table ? table.getBoundingClientRect() : null;
        const hiddenCompany = [...a.querySelectorAll(".invoice-brand, .invoice-company, .g-head-co, .gt-seller, .gz-brand, .gp-brand")].some((e) => getComputedStyle(e).visibility === "hidden" || e.getClientRects().length === 0);
        const num = a.querySelector(".inv-money, .inv-amt, .inv-totals-money, .g-right, .g-tot-grand");
        return {
          footer: foot ? foot.textContent : "",
          footInside: fr ? fr.bottom <= ar.bottom - 3 * mm && fr.top >= ar.top : true,
          contentAboveFooter: fr ? low <= fr.top + 1 : low <= ar.bottom + 1,
          lowMm: (low - ar.top) / mm,
          lowEl,
          over: a.scrollHeight > a.clientHeight + 2 || a.scrollWidth > a.clientWidth + 2,
          clipped,
          leftMm: tr ? (tr.left - ar.left) / mm : 0,
          rightMm: tr ? (ar.right - tr.right) / mm : 0,
          hiddenCompany,
          numFont: num ? getComputedStyle(num).fontFamily : "",
        };
      });
    });
  };
  for (const layout of LAYOUTS) {
    const id = layout.id;
    for (const n of [3, 40]) {
      // off: the markup is exactly what it was before the switches existed
      assert.equal(render(id, ALL_OFF, n), render(id, undefined, n), `${id}/${n}: switches off change nothing`);
      const base = await look(render(id, undefined, n));
      const on = await look(render(id, ALL_ON, n));
      assert.ok(on.length >= base.length, `${id}/${n}: margins never fit more on a page`);
      on.forEach((p, i) => {
        const where = `${id}/${n} page ${i + 1}/${on.length}`;
        assert.equal(p.footer, `Thank you for your business   ·   Page ${i + 1} of ${on.length}`, `${where}: footer line`);
        assert.ok(p.footInside, `${where}: footer on the page, clear of the paper edge`);
        assert.ok(p.contentAboveFooter, `${where}: content ends above the footer (low ${p.lowMm.toFixed(1)} mm ${p.lowEl}, without extras ${base.map((b) => b.lowMm.toFixed(1)).join("/")})`);
        assert.equal(p.over, false, `${where}: nothing runs off the page`);
        assert.equal(p.clipped, 0, `${where}: no item row hidden`);
        assert.ok(p.leftMm >= base[0].leftMm + 9.5, `${where}: left margin added (${base[0].leftMm.toFixed(1)} -> ${p.leftMm.toFixed(1)} mm)`);
        assert.ok(p.rightMm >= base[0].rightMm + 7.5, `${where}: right margin added (${base[0].rightMm.toFixed(1)} -> ${p.rightMm.toFixed(1)} mm)`);
        if (i === 0) assert.ok(p.hiddenCompany, `${where}: letterhead paper hides the company block`);
        if (p.numFont) assert.match(p.numFont, /Courier/i, `${where}: figures font (${p.numFont})`);
      });
    }
    // the widest choices together (most margin, widest fonts): still nothing hidden or cut off
    const worst = await look(render(id, { ...ALL_ON, topMm: 60, bottomMm: 40, leftMm: 12, rightMm: 12, fontBody: "courier", fontNum: "consolas" }, 40));
    worst.forEach((p, i) => {
      const where = `${id}/worst page ${i + 1}/${worst.length}`;
      assert.ok(p.contentAboveFooter, `${where}: content ends above the footer (low ${p.lowMm.toFixed(1)} mm ${p.lowEl})`);
      assert.equal(p.over, false, `${where}: nothing runs off the page`);
      assert.equal(p.clipped, 0, `${where}: no item row hidden`);
    });
  }
});
