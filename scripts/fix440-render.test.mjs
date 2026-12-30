// Fix 440: own column order and the extra column on every UAE layout, printed in a real browser.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.hidden && !l.india);

function settingsFor(layout, opts) {
  return {
    company_name: "Seller Co", address: "Seller Road, Sample City", email: "seller@example.com", phone: "0000000000", vat_trn: "100000000000003",
    bank_details: "Sample Bank\nA/c 0000", logo_url: "", currency: "AED", tax_regime: "AE", invoice_design: layout, invoice_lang: "en", invoice_text_size: "small",
    invoice_print_opts: JSON.stringify({ expandTable: true, ...opts }),
  };
}
function docWith(n) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1} with a longer description that wraps`, code: `IT-${i + 1}`, unit: "Nos", quantity: 2, unitPrice: 190.49, amount: 380.98, vatAmount: 19.05, hsnCode: "84212100", vatRate: 5 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Co", subtotal: 380.98 * n, discount: 0, vatAmount: 19.05 * n, totalAmount: 400.03 * n, items };
}
const ON = { colOrderOn: true, colOrder: ["desc", "sn", "extra", "vat", "amount", "unitPrice", "qty"], extraColOn: true, extraColSource: "hs" };

test("Fix 440: UAE layouts print the same with the switches off, and with them on the columns move, the extra column fills and the page fits", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix440-render-"));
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
  await page.emulateMedia({ media: "print" });
  const render = (id, opts, n) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(id, opts), doc: docWith(n) }));
  const look = async (body) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => [...document.querySelectorAll("article.invoice-page")].map((a) => {
      const ar = a.getBoundingClientRect();
      let low = 0;
      for (const el of a.querySelectorAll("*")) {
        const pos = getComputedStyle(el).position;
        if (pos === "absolute" || pos === "fixed" || el.closest(".invoice-sheet-page, .invoice-copy-mark, .received-stamp")) continue;
        const r = el.getBoundingClientRect();
        if (r.width && r.height) low = Math.max(low, r.bottom);
      }
      const table = a.querySelector(".invoice-a4-table");
      const heads = table ? [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim()) : [];
      const firstRow = table ? [...table.querySelectorAll("tbody tr:not(.invoice-a4-fill):not(.invoice-bf)")][0] : null;
      return { heads, cells: firstRow ? [...firstRow.children].map((td) => td.textContent.trim()) : [], fits: low <= ar.bottom - 2, right: table ? table.getBoundingClientRect().right <= ar.right + 1 : true };
    }));
  };
  for (const layout of LAYOUTS) {
    const id = layout.id;
    for (const n of [3, 40]) {
      const off = { colOrderOn: false, colOrder: ON.colOrder, extraColOn: false, extraColSource: "hs" };
      assert.equal(render(id, off, n), render(id, {}, n), `${id}/${n}: switches off change nothing`);
      const pages = await look(render(id, ON, n));
      const base = await look(render(id, {}, n));
      pages.forEach((p, i) => {
        const where = `${id}/${n} page ${i + 1}/${pages.length}`;
        assert.ok(p.fits, `${where}: the page content fits`);
        assert.ok(p.right, `${where}: the table stays inside the page`);
      });
      const p = pages[0];
      const ix = (word) => p.heads.findIndex((h) => h.includes(word));
      assert.ok(ix("HS Code") >= 0, `${id}: extra column heading (${p.heads.join(" | ")})`);
      assert.ok(ix("Description") < ix("HS Code"), `${id}: extra column after Description`);
      assert.equal(p.cells[ix("HS Code")], "84212100", `${id}: HS code printed`);
      // the figures keep their own order inside their group: VAT before NET before Rate before Qty (where shown)
      const figs = ["VAT", "NET", "Rate", "Qty"].map((w) => ix(w)).filter((x) => x >= 0);
      assert.deepEqual([...figs].sort((a, b) => a - b), figs, `${id}: figures in the chosen order (${p.heads.join(" | ")})`);
      assert.ok(Math.min(...figs) > ix("HS Code"), `${id}: text columns stay before the figures`);
      assert.ok(pages.length >= base.length, `${id}/${n}: the extra column never fits more rows on a page`);
    }
  }
});
