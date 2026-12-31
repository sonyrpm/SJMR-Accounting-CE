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

const EXTRA = {
  shipName: "Ship To Co", shipAddress: "Plot 1, Sample Road\nSample City 000000", shipGstin: "00AAAAA0000A0Z0", shipState: "Sample State",
  dispatchDocNo: "DD-0001", dispatchedThrough: "Sample Transport", destination: "Sample City", lrNo: "LR-0001", vehicleNo: "XX00XX0000",
  deliveryTerms: "Door delivery", deliveryNoteDate: "2026-11-10", eWayNo: "123456789012", eWayDate: "2026-11-10",
  irn: "a".repeat(64), ackNo: "100000000001", ackDate: "2026-11-10", signedQr: "SAMPLE-SIGNED-QR-TEXT-".repeat(8),
};

function settingsFor(opts) {
  return {
    company_name: "Seller Co", address: "Seller Road, Sample City", email: "seller@example.com", phone: "0000000000", vat_trn: "00AAAAA0000A0Z0", state_code: "27",
    currency: "INR", tax_regime: "IN", invoice_design: "gst-tally", invoice_lang: "en", invoice_text_size: "small",
    invoice_print_opts: JSON.stringify({ expandTable: true, colQty: true, colUnitPrice: true, colAmount: true, colVat: true, colTotalAmount: true, ...opts }),
  };
}
function docWith(n, extra) {
  const base = samplePrintDoc();
  const items = Array.from({ length: n }, (_, i) => ({ description: `Sample item ${i + 1}`, unit: "Nos", quantity: 2, unitPrice: 100, amount: 200, vatAmount: 36, hsnCode: "998599", vatRate: 18 }));
  return { ...base, no: "INV-0001", customerName: "Buyer Co", subtotal: 200 * n, discount: 0, vatAmount: 36 * n, totalAmount: 236 * n, roundOffAmount: 0, taxLines: [{ label: "CGST 9%", amount: 18 * n }, { label: "SGST 9%", amount: 18 * n }], items, ...(extra ? { gstExtra: extra } : {}) };
}

test("Standard GST with the extra fields, copy sets and the service variant", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix357-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = await rolldown({
    plugins: [{
      name: "raw-css",
      resolveId(source, importer) { if (source.endsWith(".css") || source.endsWith(".css?raw")) return join(dirname(importer), source); },
      load(id) {
        if (id.endsWith(".css")) return { code: "", moduleType: "js" };
        if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" };
      },
    }],
    input: join(ROOT, "src/components/print-sheet.tsx"), platform: "node", resolve: { alias: { "@": join(ROOT, "src") } }, external: ["react", "react/jsx-runtime"], logLevel: "silent",
  });
  const output = join(dir, "sheet.mjs");
  await bundle.write({ file: output, format: "esm" });
  await bundle.close();
  const { PrintSheet } = await import(pathToFileURL(output).href);
  const render = (opts, doc) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(opts), doc }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const html = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`;
  const dump = process.env.FIX357_DUMP || "";
  const measure = async (name, body) => {
    if (dump) writeFileSync(join(dump, `${name}.html`), html(body));
    await page.setContent(html(body));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => ({
      pages: document.querySelectorAll("article.gst-sheet").length,
      over: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollHeight > a.clientHeight + 2).length,
      text: document.body.innerText,
      clipped: (() => { let n = 0; for (const items of document.querySelectorAll("article.gst-sheet .g-items")) { const ir = items.getBoundingClientRect(); for (const tr of items.querySelectorAll("tbody tr")) if (tr.getBoundingClientRect().bottom > ir.bottom + 3) n += 1; } return n; })(),
      svgs: document.querySelectorAll("article.gst-sheet svg").length,
      qty: [...document.querySelectorAll("article.gst-sheet th")].map((th) => (th.textContent || "").trim()),
    }));
  };

  // no extras: nothing new is printed
  const plain = await measure("plain", render({}, docWith(3)));
  assert.equal(plain.pages, 1);
  assert.doesNotMatch(plain.text, /Consignee|IRN|e-Way|Dispatch/);

  // all extras: they print, the page still fits
  const full = await measure("full", render({}, docWith(3, EXTRA)));
  assert.equal(full.pages, 1);
  assert.equal(full.over, 0, "the sheet with all extras fits one A4 page");
  for (const word of ["Consignee (Ship to)", "Ship To Co", "00AAAAA0000A0Z0", "Dispatch Doc No.", "Sample Transport", "Motor Vehicle No.", "XX00XX0000", "e-Way Bill No.", "123456789012", "IRN", "100000000001", "10/11/2026"]) {
    assert.ok(full.text.includes(word), `printed: ${word}`);
  }
  assert.ok(full.svgs >= 1, "the signed QR is drawn");

  // many rows with the header taller: more pages, every page fits
  const many = await measure("many", render({}, docWith(40, EXTRA)));
  assert.ok(many.pages >= 2);
  assert.equal(many.over + many.clipped, 0, "every page of the long invoice fits and no row is hidden");

  // copy sets: the same pages once per label
  const three = await measure("three", render({ gstCopySet: "three" }, docWith(3, EXTRA)));
  assert.equal(three.pages, 3);
  for (const label of ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER"]) assert.ok(three.text.includes(label), label);
  const two = await measure("two", render({ gstCopySet: "two" }, docWith(3)));
  assert.equal(two.pages, 2);
  assert.ok(!two.text.includes("TRIPLICATE"));
  const single = await measure("single", render({}, docWith(3)));
  assert.ok(single.text.includes("ORIGINAL FOR RECIPIENT"));
  assert.ok(!single.text.includes("DUPLICATE"));

  // service variant: no Quantity / Rate / per columns, the amount stays
  const service = await measure("service", render({ gstHideQtyRate: true }, docWith(3, EXTRA)));
  assert.ok(!service.qty.includes("Quantity") && !service.qty.includes("Rate") && !service.qty.includes("per"), service.qty.join("|"));
  assert.ok(service.qty.includes("Amount") && service.qty.includes("HSN/SAC"));
  assert.equal(service.over, 0);
  assert.ok(plain.qty.includes("Quantity"));
});
