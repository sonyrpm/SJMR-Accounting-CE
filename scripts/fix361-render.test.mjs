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

const EXTRA = {
  shipName: "Ship To Co", shipAddress: "Plot 1, Sample Road\nSample City 000000", shipGstin: "00AAAAA0000A0Z0", shipState: "Sample State",
  dispatchDocNo: "DD-0001", dispatchedThrough: "Sample Transport", destination: "Sample City", lrNo: "LR-0001", vehicleNo: "XX00XX0000",
  deliveryTerms: "Door delivery", deliveryNoteDate: "2026-11-10", eWayNo: "123456789012", eWayDate: "2026-11-10",
  irn: "a".repeat(64), ackNo: "100000000001", ackDate: "2026-11-10", signedQr: "SAMPLE-SIGNED-QR-TEXT-".repeat(8),
};

test("every GST layout prints the ship-to, transport, e-way bill and the e-invoice answer, and every page fits", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT2, ".fix361-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plugin = {
    name: "raw-css",
    resolveId(source, importer) { if (source.endsWith(".css") || source.endsWith(".css?raw")) return join(dirname(importer), source); },
    load(id) {
      if (id.endsWith(".css")) return { code: "", moduleType: "js" };
      if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" };
    },
  };
  const bundle = await rolldown({ plugins: [plugin], input: join(ROOT2, "src/components/print-sheet.tsx"), platform: "node", resolve: { alias: { "@": join(ROOT2, "src") } }, external: ["react", "react/jsx-runtime"], logLevel: "silent" });
  await bundle.write({ file: join(dir, "sheet.mjs"), format: "esm" });
  await bundle.close();
  const { PrintSheet } = await import(pathToFileURL(join(dir, "sheet.mjs")).href);
  const render = (layout, doc, view) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(layout, view), doc }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT2, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT2, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const dump = process.env.FIX361_DUMP || "";
  const look = async (name, body) => {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`;
    if (dump) writeFileSync(join(dump, `${name}.html`), html);
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => ({
      pages: document.querySelectorAll("article.gst-sheet").length,
      over: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollHeight > a.clientHeight + 2).length,
      wide: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollWidth > a.clientWidth + 2).length,
      text: document.body.innerText,
      // rows hidden behind the totals: a row whose bottom is below the item area (the item area clips silently)
      clipped: (() => { let n = 0; for (const items of document.querySelectorAll("article.gst-sheet .g-items")) { const ir = items.getBoundingClientRect(); for (const tr of items.querySelectorAll("tbody tr")) if (tr.getBoundingClientRect().bottom > ir.bottom + 3) n += 1; } return n; })(),
      qr: document.querySelectorAll("article.gst-sheet .g-irn svg, article.gst-sheet .gt-irn svg, article.gst-sheet .gp-qr svg").length,
    }));
  };
  for (const layout of LAYOUTS) {
    const plain = await look(`${layout}-plain`, render(layout, docWith(3)));
    assert.ok(!/Ship to|IRN|e-Way|Dispatch/i.test(plain.text), `${layout}: nothing new without the fields`);
    const full = await look(`${layout}-full`, render(layout, { ...docWith(3), gstExtra: EXTRA }));
    assert.equal(full.pages, 1, layout);
    assert.equal(full.over + full.wide + full.clipped, 0, `${layout}: one page with every field fits, no row hidden`);
    // the compact Professional band uses short labels
    const labels = layout === "gst-professional" ? ["Dispatch doc", "Vehicle no", "e-Way bill"] : ["Dispatch Doc No.", "Motor Vehicle No.", "e-Way Bill No."];
    for (const word of ["Ship To Co", "Sample Road", "Sample City 000000", ...labels, "Sample Transport", "XX00XX0000", "123456789012", "IRN", "100000000001", "10/11/2026"]) {
      assert.ok(full.text.toLowerCase().includes(word.toLowerCase()), `${layout}: prints ${word}`);
    }
    assert.ok(full.qr >= 1, `${layout}: the signed QR is drawn`);
    const long = await look(`${layout}-long`, render(layout, { ...docWith(45), gstExtra: EXTRA }));
    assert.ok(long.pages >= 2);
    assert.equal(long.over + long.wide + long.clipped, 0, `${layout}: every page of a long invoice with every field fits, no row hidden (${long.clipped})`);
    // Fix 943: the typed lines of the extra text stay separate lines, and the pages leave room for them
    const typed = docWith(24); typed.items = typed.items.map((it) => ({ ...it, extraDesc: "\nBatch 12\nExp 2027\nCheck before use" }));
    const lines = await look(`${layout}-extra-lines`, render(layout, typed));
    assert.match(lines.text, /Batch 12\n+Exp 2027\n+Check before use/, `${layout}: extra lines are not run together`);
    assert.equal(lines.over + lines.wide + lines.clipped, 0, `${layout}: 24 items with three extra lines fit, no row hidden (${lines.clipped})`);
    // only some fields: ship-to alone, e-way alone
    const some = await look(`${layout}-some`, render(layout, { ...docWith(3), gstExtra: { shipName: "Only Ship Co", eWayNo: "123456789012" } }));
    assert.ok(some.text.includes("Only Ship Co") && some.text.includes("123456789012"), layout);
    assert.equal(some.over + some.wide + some.clipped, 0, `${layout}: partial fields fit`);
  }
});
