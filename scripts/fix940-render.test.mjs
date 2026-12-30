// Fix 940: Modern Lines and Modern Number printed in a real browser, with Save PDF's own rules too: nothing runs off a page, the
// signatures stand at the foot, the large total and the contacts are where they belong, no filled area, the options work.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KINDS = ["invoice", "quotation", "proforma", "credit-note", "delivery-note", "purchase", "purchase-order", "debit-note"];
const PDF = (() => { const t = readFileSync(join(ROOT, "src/lib/pdf-service.ts"), "utf8"), end = t.indexOf("</style></head>"); return t.slice(t.lastIndexOf("<style>", end) + 7, end); })();

function sheet(layout, { kind = "invoice", lang = "both", n = 4, long = false, opts = {}, ...more } = {}) {
  const items = Array.from({ length: n }, (_, i) => ({ description: long && i % 4 === 0 ? "Reverse osmosis membrane 4040 low pressure high rejection, complete with adaptors and seals" : "RO membrane 4040", extraDesc: long && i % 6 === 0 ? "Serial 12345" : "", unit: "NOS", quantity: 4, unitPrice: 685, amount: 2740, vatAmount: 137, vatRate: 5 }));
  const doc = { ...samplePrintDoc(), no: long ? "SJMR/INV/2026-27/000148" : "INV-2026-0148", date: "2026-12-28", dueDate: "2027-01-27", invoiceNo: "INV-77", invoiceDate: "2026-12-01", invoiceTotal: 9000, items, taxLines: [], subtotal: 2740 * n, discount: 0, vatAmount: 137 * n, totalAmount: 2877 * n,
    customerName: long ? "Blue Harbour General Trading and Contracting Company LLC Branch of Dubai" : "Blue Harbour LLC", customerTrn: "100200300400003", customerAddress: long ? "Warehouse 14, Al Quoz Industrial Area 3, Street 22B, near Oasis Centre, Dubai, United Arab Emirates" : "Dubai" };
  const settings = { company_name: long ? "Crescent Water Treatment Systems and Trading Company LLC" : "Crescent Water LLC", company_name_ar: "كريسنت لأنظمة المياه", address: "Industrial Area 2, Ajman", email: "accounts@example.com", phone: "+971 6 700 0000", vat_trn: "100123456700003", bank_details: "Bank: X\nIBAN: 1", logo_url: "", currency: "AED", tax_regime: "AE", country_code: "AE",
    invoice_design: layout, invoice_lang: lang, invoice_accent: "#7a2430", invoice_text_size: "small", invoice_company_size: "large", invoice_title_size: "large", invoice_print_opts: JSON.stringify(opts), ...more };
  return { kind, settings, doc };
}

test("both modern sheets: every document, language and length stays on its pages; the options work", async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix940-render-"));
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
  const look = async (props, pdf = false, media = "print") => {
    await page.emulateMedia({ media });
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style>${pdf ? `<style>${PDF}</style>` : ""}</head><body>${renderToStaticMarkup(createElement(PrintSheet, props))}</body></html>`);
    return page.evaluate(() => {
      const pages = [...document.querySelectorAll("article.invoice-page")], at = (e) => (e ? e.getBoundingClientRect() : null), last = pages.at(-1), foot = last.querySelector(".invoice-a4-foot");
      const filled = [...document.querySelectorAll("article.invoice-page *")].filter((e) => { const c = getComputedStyle(e).backgroundColor; return c !== "rgba(0, 0, 0, 0)" && c !== "transparent" && c !== "rgb(255, 255, 255)"; });
      return {
        pages: pages.length, over: pages.some((a) => a.scrollHeight > a.clientHeight + 1 || a.scrollWidth > a.clientWidth + 1),
        text: document.body.innerText, filled: filled.length, boxes: [...document.querySelectorAll(".invoice-bottom, .invoice-extra-boxes, .invoice-meta")].filter((e) => getComputedStyle(e).outlineStyle !== "none" || getComputedStyle(e).borderLeftWidth !== "0px").length,
        total: document.querySelectorAll(".modern-total").length, number: document.querySelectorAll(".modern-no").length, contact: Boolean(at(document.querySelector(".modern-contact"))),
        // how far the last block ends above the page's bottom edge (the page keeps 8 mm)
        gap: foot ? (at(last).bottom - at(last.querySelector(".modern-contact") || foot).bottom) * 25.4 / 96 : null,
        fill: document.querySelectorAll(".invoice-a4-fill").length, hidden: [...document.querySelectorAll(".modern-contact, .invoice-brand")].map((e) => getComputedStyle(e).visibility),
        head: getComputedStyle(document.querySelector("thead th")).backgroundColor, font: getComputedStyle(document.querySelector(".invoice-title-en, .invoice-title-ar")).fontFamily,
      };
    });
  };
  for (const layout of ["banded", "formal"]) {
    for (const kind of KINDS) for (const [lang, n, long, pdf] of [["both", 4, false, true], ["en", 34, false, false], ["both", 34, true, false], ["ar", 12, true, true]]) {
      const what = `${layout}/${kind}/${lang}/${n}${long ? "/long" : ""}${pdf ? "/pdf" : ""}`, props = sheet(layout, { kind, lang, n, long }), r = await look(props, pdf);
      assert.equal(r.over, false, `${what}: nothing runs off a page`);
      assert.equal(r.pages, planPrintPages(kind, props.settings, props.doc).length, `${what}: pages as planned`);
      assert.deepEqual([r.filled, r.boxes], [0, 0], `${what}: no filled area, no box`);
      assert.ok(Math.abs(r.gap - 8) < 0.6, `${what}: the page ends with the signatures (${r.gap})`);
      assert.equal(r.total, layout === "banded" && kind !== "delivery-note" ? r.pages : 0, `${what}: large total`);
      assert.equal(r.number, layout === "formal" ? r.pages : 0, `${what}: large number`);
      assert.equal(r.contact, layout === "formal", `${what}: contacts at the foot`);
      assert.ok(r.text.includes("100123456700003"), `${what}: the company's tax number prints`);
      assert.ok(r.text.includes(props.doc.no), `${what}: the document number prints`);
    }
    for (const size of ["vsmall", "xlarge"]) assert.equal((await look(sheet(layout, { n: 30, invoice_text_size: size, invoice_company_size: size, invoice_title_size: size }))).over, false, `${layout}: ${size} text`);
    const fill = await look(sheet(layout, { opts: { expandModern: true } }), true);
    assert.deepEqual([fill.fill, fill.over], [1, false], "the items stretch when the tick is on");
    assert.equal((await look(sheet(layout, { opts: { expandTable: true } }))).fill, 0, "the older tick does not stretch a modern sheet");
    const extras = await look(sheet(layout, { n: 30, opts: { pageExtras: { margins: true, top: 40, bottom: 10, left: 8, right: 8, letterhead: true, footer: true, footerText: "Thank you", fonts: true, bodyFont: "georgia", headFont: "georgia" } } }));
    assert.equal(extras.over, false, "margins and a footer line");
    assert.ok(extras.hidden.every((v) => v === "hidden"), "letterhead paper: no company block and no contacts");
    // the preview on the screen shows the same pages as the print
    for (const n of [4, 34]) { const seen = await look(sheet(layout, { n }), false, "screen"); assert.equal(seen.over, false, `${layout}: preview, ${n} items`); assert.ok(Math.abs(seen.gap - 8) < 0.6, `${layout}: preview ends with the signatures (${seen.gap})`); }
    // a paid invoice has blank space under the last item for the PAID stamp, inside the table
    const paid = sheet(layout); paid.doc.receivedInFull = true;
    assert.equal((await look(paid)).fill, 1, `${layout}: room for the stamp`);
    assert.equal((await look({ ...paid, settings: { ...paid.settings, paid_stamp_on: false } })).fill, 0, `${layout}: no stamp, no space`);
    assert.equal((await look(sheet(layout, { opts: { address: false, phone: false, email: false, trn: false } }))).contact, false, "no contact details: no empty line at the foot");
    const heading = await look(sheet(layout, { invoice_header_override: true, invoice_table_header_color: "#112233" }));
    assert.equal(heading.head, "rgb(17, 34, 51)", "a heading colour the company chose still prints");
  }
  assert.equal((await look(sheet("banded", { opts: { showTotalTop: false } }))).total, 0, "the large total can be switched off");
});
