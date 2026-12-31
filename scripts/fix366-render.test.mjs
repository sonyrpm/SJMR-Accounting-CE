// Fix 366: the e-way bill sheet. Based on the Fix 361 render test: the India GST Standard layout with ship-to, transport, e-way bill, IRN / Ack / signed QR, copy sets and the service
// (no quantity / rate) variant, printed in a real browser. Made-up names and numbers only.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

test("the e-way bill sheet prints after the first copy only when the option is on and the invoice has an e-way bill", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT2, ".fix366-render-"));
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
  const render = (layout, doc, opts) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(layout, undefined, opts), doc }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT2, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT2, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const look = async (body) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${body}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => ({
      order: [...document.querySelectorAll("article.gst-sheet")].map((a) => (a.querySelector("[data-eway-sheet]") ? "eway" : "invoice")),
      over: [...document.querySelectorAll("article.gst-sheet")].filter((a) => a.scrollHeight > a.clientHeight + 2 || a.scrollWidth > a.clientWidth + 2).length,
      text: document.body.innerText,
    }));
  };
  const ewayExtra = { ...EXTRA, eWayMode: "1", eWayDistance: "58", eWayGenerated: "2026-11-10 05:12:00 PM", eWayValidTill: "2026-11-11 11:59:00 PM" };
  for (const layout of LAYOUTS) {
    const on = await look(render(layout, { ...docWith(3), gstExtra: ewayExtra }, { gstEwaySheet: true, gstCopySet: "two" }));
    assert.deepEqual(on.order, ["invoice", "eway", "invoice"], `${layout}: invoice, e-way bill sheet, then the second copy`);
    assert.equal(on.over, 0, `${layout}: every page fits`);
    for (const word of ["e-Way Bill No. : 123456789012", "1 - Road", "58 KM", "10-Nov-26 5:12 PM", "11-Nov-26 11:59 PM", "Outward-Supply", "Goods Details", "Sample item 3"]) assert.ok(on.text.includes(word), `${layout}: prints ${word}`);
    const off = await look(render(layout, { ...docWith(3), gstExtra: ewayExtra }, { gstCopySet: "two" }));
    assert.deepEqual(off.order, ["invoice", "invoice"], `${layout}: option off = no e-way sheet`);
    const none = await look(render(layout, { ...docWith(3), gstExtra: { ...ewayExtra, eWayNo: "" } }, { gstEwaySheet: true }));
    assert.deepEqual(none.order, ["invoice"], `${layout}: no e-way bill number = no sheet`);
  }
});
