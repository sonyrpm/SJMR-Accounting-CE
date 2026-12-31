// Fix 357: the India GST Standard layout with ship-to, transport, e-way bill, IRN / Ack / signed QR, copy sets and the service
// (no quantity / rate) variant, printed in a real browser. Made-up names and numbers only.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const ROOT2 = ROOT;
const LAYOUTS = ["gst-tally", "gst-sample1", "gst-zoho", "gst-professional"];
const COLS = { "gst-tally": ["sn", "qty", "rate", "unit"], "gst-sample1": ["sn", "qty", "rate", "gstPct"], "gst-zoho": ["sn", "qty", "rate", "gstPct"], "gst-professional": ["sn", "qty", "rate", "gstPct", "gst", "total"] };
// the heading each hideable column prints on each layout
const HEAD = {
  "gst-tally": { sn: "Sl No.", qty: "Quantity", rate: "Rate", unit: "per" },
  "gst-sample1": { sn: "Sr. No.", qty: "Qty", rate: "Rate", gstPct: "GST %" },
  "gst-zoho": { sn: "#", qty: "Qty", rate: "Rate", gstPct: "GST" },
  "gst-professional": { sn: "#", qty: "Qty", rate: "Rate", gstPct: "GST %", gst: "GST amount", total: "Total" },
};

function settingsFor(layout, view, extra = {}) {
  return {
    company_name: "Seller Co", address: "Seller Road, Sample City", email: "seller@example.com", phone: "0000000000", website: "www.example.com", vat_trn: "00AAAAA0000A0Z0", state_code: "27",
    bank_details: "Sample Bank\nA/c 0000", logo_url: "", currency: "INR", tax_regime: "IN", invoice_design: layout, invoice_lang: "en", invoice_text_size: "small",
    invoice_print_opts: JSON.stringify({ expandTable: true, ...(view ? { gstView: view } : {}), ...extra }),
  };
}
function docWith(n) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1}`, unit: "Nos", quantity: 2, unitPrice: 100, amount: 200, vatAmount: 36, hsnCode: "998599", vatRate: 18 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Co", notes: "Sample note text", subtotal: 200 * n, discount: 0, vatAmount: 36 * n, totalAmount: 236 * n, roundOffAmount: 0, taxLines: [{ label: "CGST 9%", amount: 18 * n }, { label: "SGST 9%", amount: 18 * n }], items,
    createdAt: "2026-11-17T08:30:00Z", doNo: "DO-77", poNo: "PO-88" };
}

test("every GST layout honours the Invoice Design options and every page still fits", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT2, ".fix359-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plugin = {
    name: "raw-css",
    resolveId(source, importer) { if (source.endsWith(".css") || source.endsWith(".css?raw")) return join(dirname(importer), source); },
    load(id) {
      if (id.endsWith(".css")) return { code: "", moduleType: "js" };
      if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" };
    },
  };
  const build = async (input, file) => {
    const bundle = await rolldown({ plugins: [plugin], input: join(ROOT2, input), platform: "node", resolve: { alias: { "@": join(ROOT2, "src") } }, external: ["react", "react/jsx-runtime"], logLevel: "silent" });
    await bundle.write({ file: join(dir, file), format: "esm" });
    await bundle.close();
    return import(pathToFileURL(join(dir, file)).href);
  };
  const { PrintSheet } = await build("src/components/print-sheet.tsx", "sheet.mjs");
  const panels = await build("src/components/gst-design-panels.tsx", "panels.mjs");
  const render = (layout, view, doc, extra) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(layout, view, extra), doc }));

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT2, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT2, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const dump = process.env.FIX359_DUMP || "";
  const html = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`;
  const look = async (name, body) => {
    if (dump) writeFileSync(join(dump, `${name}.html`), html(body));
    await page.setContent(html(body));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => ({
      pages: document.querySelectorAll("article.gst-sheet").length,
      over: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollHeight > a.clientHeight + 2).length,
      wide: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollWidth > a.clientWidth + 2).length,
      text: document.body.innerText,
      // rows hidden behind the totals: a row whose bottom is below the item area (the item area clips silently)
      clipped: (() => { let n = 0; for (const items of document.querySelectorAll("article.gst-sheet .g-items")) { const ir = items.getBoundingClientRect(); for (const tr of items.querySelectorAll("tbody tr")) if (tr.getBoundingClientRect().bottom > ir.bottom + 3) n += 1; } return n; })(),
      heads: [...document.querySelectorAll("article.gst-sheet th")].map((th) => (th.textContent || "").trim()),
      firstPageRows: document.querySelectorAll("article.gst-sheet:first-of-type .g-body tr").length,
      customProp: document.querySelector("article.gst-sheet")?.getAttribute("style") || "",
    }));
  };

  for (const layout of LAYOUTS) {
    const base = await look(`${layout}-default`, render(layout, undefined, docWith(3)));
    assert.equal(base.over, 0, `${layout}: default fits`);
    // defaults print what they always did
    assert.match(base.text, /Seller Co/);
    assert.ok(!base.text.includes("Sample note text"), `${layout}: notes are off by default`);
    assert.ok(!base.text.includes("www.example.com"), `${layout}: website is off by default`);
    assert.ok(!base.text.includes("Received by"), `${layout}: Received by is off by default`);
    // every hideable column: its heading goes, the others stay, the page still fits, nothing gets wider than A4
    for (const k of COLS[layout]) {
      const r = await look(`${layout}-no-${k}`, render(layout, { cols: { [k]: false } }, docWith(3)));
      const n = (heads, h) => heads.filter((x) => x === h).length;
      assert.ok(n(r.heads, HEAD[layout][k]) < n(base.heads, HEAD[layout][k]), `${layout}: ${k} heading is gone`);
      for (const other of COLS[layout]) if (other !== k) assert.equal(n(r.heads, HEAD[layout][other]), n(base.heads, HEAD[layout][other]), `${layout}: ${other} stays when ${k} is hidden`);
      assert.equal(r.over + r.wide, 0, `${layout}: fits without ${k}`);
    }
    // all columns hidden at once
    const none = await look(`${layout}-no-cols`, render(layout, { cols: Object.fromEntries(COLS[layout].map((k) => [k, false])) }, docWith(3)));
    assert.equal(none.over + none.wide, 0, `${layout}: fits with every hideable column hidden`);
    // heading rename
    const renamed = await look(`${layout}-label`, render(layout, { labels: { qty: "Nos" } }, docWith(3)));
    assert.ok(renamed.heads.includes("Nos"), `${layout}: renamed heading`);
    // everything optional on
    const all = await look(`${layout}-all-on`, render(layout, { website: true, time: true, notes: true, received: true, delivered: true, signCustomer: true, signCompany: true, doNo: true, signText: "Authorised for Seller", custSignText: "Buyer sign", totalsPt: 9 }, docWith(3)));
    assert.equal(all.over + all.wide + all.clipped, 0, `${layout}: fits with everything on`);
    for (const word of ["Sample note text", "www.example.com", "Received by", "Delivered by", "Buyer sign", "Authorised for Seller", "DO-77"]) assert.ok(all.text.toLowerCase().includes(word.toLowerCase()), `${layout}: prints ${word}`);
    assert.match(all.customProp, /--g-tot-pt:\s*9pt/);
    // switched off
    const off = await look(`${layout}-off`, render(layout, { words: false, bank: false, logo: false, companyName: false, address: false, phone: false, email: false, terms: false, poNo: false, signCompany: false, signCustomer: false }, docWith(3)));
    assert.equal(off.over + off.wide, 0, `${layout}: fits with things switched off`);
    assert.ok(!/in words|Amount in words/i.test(off.text), `${layout}: words off`);
    assert.ok(!off.text.includes("Sample Bank"), `${layout}: bank off`);
    assert.ok(!off.text.includes("Seller Road"), `${layout}: address off`);
    assert.ok(!off.text.includes("PO-88"), `${layout}: PO off`);
    // long invoice with everything on: every page fits
    const long = await look(`${layout}-long`, render(layout, { notes: true, received: true, delivered: true, signCustomer: true, website: true }, docWith(45)));
    assert.ok(long.pages >= 2);
    assert.equal(long.over + long.wide + long.clipped, 0, `${layout}: every page of a long invoice fits, no row hidden (${long.clipped})`);
  }

  // the Invoice Design panels: GST columns only where the layout has them
  const panelText = (layout) => renderToStaticMarkup(createElement(panels.GstTableCard, { layout, opts: parsePrintOpts2(settingsFor(layout).invoice_print_opts), onView: () => undefined, onHideQtyRate: () => undefined }));
  assert.match(panelText("gst-professional"), /GST amount/);
  assert.doesNotMatch(panelText("gst-tally"), /GST amount/);
  assert.match(panelText("gst-tally"), /Unit \(per\)/);
  const header = renderToStaticMarkup(createElement(panels.GstHeaderCard, { layout: "gst-tally", opts: parsePrintOpts2("{}"), onView: () => undefined }));
  assert.match(header, /GSTIN/);
  assert.match(header, /always printed/);
});

function parsePrintOpts2(text) { return JSON.parse(text); }
