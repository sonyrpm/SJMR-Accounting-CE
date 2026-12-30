/**
 * Fix 484: a Due Date line under Date in the printed invoice Invoice Details box.
 * Future due date (later than the invoice date) prints in bold in the same date format as Date.
 * Same day or empty (cash on delivery) prints "On Receipt" / "عند الاستلام". Tax invoices only.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVOICE_LAYOUTS, parsePrintOpts } from "./invoice-theme.ts";
import { TAB_OPTS } from "./design-tools.ts";
import { toSheet } from "./print-doc.ts";
import { printDueDateOptionOn, printDueDisplay, printShowsDueDate } from "./print-due-date.ts";
import type { Setting } from "./types.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UAE_LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.india).map((l) => l.id);
const FUTURE = "26/12/2026";

function aeSettings(over: Record<string, unknown> = {}) {
  return {
    id: "company",
    company_name: "Al Noor Trading LLC",
    address: "Sharjah, UAE",
    email: "sales@alnoor.example",
    phone: "0500000000",
    vat_trn: "100234567890003",
    currency: "AED",
    tax_regime: "AE",
    einvoice_enabled: true,
    invoice_design: "zoho",
    invoice_lang: "both",
    invoice_text_size: "small",
    invoice_print_opts: "{}",
    ...over,
  } as unknown as Setting;
}

function invoiceDoc(over: Record<string, unknown> = {}) {
  return toSheet("invoice", {
    invoiceNo: "FZ-INV/2026/0050",
    invoiceDate: "2026-11-25",
    customerName: "Noor Electronics",
    customerCode: "C-12",
    poNo: "PO-9",
    doNo: "DO-3",
    paymentTerms: "Net 30",
    subtotal: 10.1,
    vatAmount: 0.51,
    totalAmount: 10.61,
    vatKind: "STANDARD",
    items: [{
      description: "USB-C Cable 1m",
      quantity: 1,
      unit: "PCS",
      unitPrice: 10.1,
      amount: 10.1,
      vatAmount: 0.51,
      vatRate: 5,
    }],
    ...over,
  });
}

test("Fix 484: the design option defaults On for UAE e-invoicing and Off otherwise; an explicit tick wins", () => {
  const unset = parsePrintOpts("{}");
  assert.equal(unset.showDueDate, undefined);
  assert.equal(printDueDateOptionOn(unset, { tax_regime: "AE", einvoice_enabled: true }), true);
  assert.equal(printDueDateOptionOn(unset, { tax_regime: "AE", einvoice_enabled: false }), false);
  assert.equal(printDueDateOptionOn(unset, { tax_regime: "IN", einvoice_enabled: true }), false);
  assert.equal(printDueDateOptionOn(unset, {}), false);
  assert.equal(printDueDateOptionOn(parsePrintOpts(JSON.stringify({ showDueDate: false })), { tax_regime: "AE", einvoice_enabled: true }), false);
  assert.equal(printDueDateOptionOn(parsePrintOpts(JSON.stringify({ showDueDate: true })), { tax_regime: "IN" }), true);
  assert.equal(printShowsDueDate("invoice", unset, { tax_regime: "AE", einvoice_enabled: true }), true);
  assert.equal(printShowsDueDate("proforma", unset, { tax_regime: "AE", einvoice_enabled: true }), false);
  assert.equal(printShowsDueDate("quotation", parsePrintOpts(JSON.stringify({ showDueDate: true })), { tax_regime: "AE", einvoice_enabled: true }), false);
  assert.equal(printShowsDueDate("credit-note", parsePrintOpts(JSON.stringify({ showDueDate: true })), {}), false);
  assert.equal(printShowsDueDate("debit-note", parsePrintOpts(JSON.stringify({ showDueDate: true })), {}), false);
  assert.equal(printShowsDueDate("delivery-note", parsePrintOpts(JSON.stringify({ showDueDate: true })), {}), false);
  assert.equal(printShowsDueDate("receipt", parsePrintOpts(JSON.stringify({ showDueDate: true })), {}), false);
  assert.ok(TAB_OPTS.header.includes("showDueDate"));
  const design = fs.readFileSync(path.join(ROOT, "src/routes/_authed/invoice-design.tsx"), "utf8");
  assert.match(design, /setOpt\("showDueDate", v\)/);
  assert.match(design, /under Date; shows On Receipt when due the same day/);
});

test("Fix 484: a later due date is formatted like Date; the same day or an empty date is On Receipt", () => {
  assert.deepEqual(printDueDisplay("2026-11-25", "2026-12-26"), { kind: "date", text: FUTURE });
  assert.deepEqual(printDueDisplay("2026-11-25", "2026-11-25"), { kind: "on-receipt" });
  assert.deepEqual(printDueDisplay("2026-11-25", ""), { kind: "on-receipt" });
  assert.deepEqual(printDueDisplay("2026-11-25", undefined), { kind: "on-receipt" });
  assert.deepEqual(printDueDisplay("2026-11-25", "2026-11-24"), { kind: "on-receipt" });
  const saved = toSheet("invoice", { invoiceNo: "1", invoiceDate: "2026-11-25", dueDate: "2026-12-26", items: [] });
  assert.equal(saved.dueDate, "2026-12-26");
  const empty = toSheet("invoice", { invoiceNo: "1", invoiceDate: "2026-11-25", items: [] });
  assert.equal(empty.dueDate, undefined);
  const pf = toSheet("proforma", { proformaNo: "P-1", proformaDate: "2026-11-25", dueDate: "2026-12-26", items: [] });
  assert.equal(pf.dueDate, undefined);
});

test("Fix 484: PrintSheet shows Due Date on every Classic layout when on, hides it when off, and leaves Payment Terms in the footer", async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");

  const dir = fs.mkdtempSync(path.join(ROOT, ".fix484-print-"));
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
  const { PrintSheet } = await import(pathToFileURL(path.join(dir, "sheet.mjs")).href);
  const render = (settings: Setting, doc = invoiceDoc({ dueDate: "2026-12-26" }), kind: "invoice" | "proforma" | "quotation" | "credit-note" | "debit-note" | "delivery-note" = "invoice") =>
    renderToStaticMarkup(createElement(PrintSheet, { kind, settings, doc: kind === "invoice" ? doc : toSheet(kind, {
      invoiceNo: "FZ-INV/2026/0050",
      invoiceDate: "2026-11-25",
      proformaNo: "PF-1",
      proformaDate: "2026-11-25",
      quotationNo: "Q-1",
      quotationDate: "2026-11-25",
      doNo: "DO-3",
      doDate: "2026-11-25",
      customerName: "Noor Electronics",
      dueDate: "2026-12-26",
      paymentTerms: "Net 30",
      terms: "Net 30",
      subtotal: 10.1,
      vatAmount: 0.51,
      totalAmount: 10.61,
      items: [{ description: "USB-C Cable 1m", quantity: 1, unitPrice: 10.1, amount: 10.1, vatAmount: 0.51, vatRate: 5 }],
    }) }));

  const futureDoc = invoiceDoc({ dueDate: "2026-12-26" });
  const sameDayDoc = invoiceDoc({ dueDate: "2026-11-25" });
  const emptyDoc = invoiceDoc();

  for (const layout of UAE_LAYOUTS) {
    const onFuture = render(aeSettings({ invoice_design: layout, invoice_print_opts: JSON.stringify({ showDueDate: true }) }), futureDoc);
    assert.match(onFuture, /Due Date/, `${layout}: label when on`);
    assert.match(onFuture, /تاريخ الاستحقاق/, `${layout}: Arabic label when on`);
    assert.match(onFuture, new RegExp(`<b[^>]*>${FUTURE}</b>`), `${layout}: future date is bold`);
    assert.doesNotMatch(onFuture, /On Receipt/, `${layout}: future date is not On Receipt`);
    // Payment Terms stays in the footer block, not as a new header cell replacing the terms box
    assert.match(onFuture, /Payment [Tt]erms|شروط الدفع/, `${layout}: Payment Terms still printed`);

    const onReceipt = render(aeSettings({ invoice_design: layout, invoice_print_opts: JSON.stringify({ showDueDate: true }) }), sameDayDoc);
    assert.match(onReceipt, /On Receipt/, `${layout}: same-day is On Receipt`);
    assert.match(onReceipt, /عند الاستلام/, `${layout}: Arabic On Receipt`);
    assert.doesNotMatch(onReceipt, new RegExp(`<b[^>]*>${FUTURE}</b>`), `${layout}: same-day is not the future date`);

    const onEmpty = render(aeSettings({ invoice_design: layout, invoice_print_opts: JSON.stringify({ showDueDate: true }) }), emptyDoc);
    assert.match(onEmpty, /On Receipt/, `${layout}: empty due date is On Receipt`);

    const off = render(aeSettings({
      invoice_design: layout,
      einvoice_enabled: false,
      invoice_print_opts: JSON.stringify({ showDueDate: false }),
    }), futureDoc);
    assert.doesNotMatch(off, /Due Date/, `${layout}: hidden when off`);
    assert.doesNotMatch(off, /تاريخ الاستحقاق/, `${layout}: Arabic hidden when off`);
    assert.doesNotMatch(off, /On Receipt/, `${layout}: On Receipt hidden when off`);

    // Unset + UAE e-invoicing on → default On
    const defOn = render(aeSettings({ invoice_design: layout, invoice_print_opts: "{}" }), futureDoc);
    assert.match(defOn, /Due Date/, `${layout}: default On when UAE e-invoicing is on`);

    // Unset + e-invoicing off → default Off
    const defOff = render(aeSettings({ invoice_design: layout, einvoice_enabled: false, invoice_print_opts: "{}" }), futureDoc);
    assert.doesNotMatch(defOff, /Due Date/, `${layout}: default Off when e-invoicing is off`);
  }

  // Language modes on zoho
  const arOnly = render(aeSettings({ invoice_design: "zoho", invoice_lang: "ar", invoice_print_opts: JSON.stringify({ showDueDate: true }) }), sameDayDoc);
  assert.match(arOnly, /عند الاستلام/);
  assert.doesNotMatch(arOnly, />On Receipt</);
  const enOnly = render(aeSettings({ invoice_design: "zoho", invoice_lang: "en", invoice_print_opts: JSON.stringify({ showDueDate: true }) }), sameDayDoc);
  assert.match(enOnly, /On Receipt/);
  assert.doesNotMatch(enOnly, /عند الاستلام/);

  // Other document kinds never get the row, even with the tick on
  for (const kind of ["proforma", "quotation", "credit-note", "debit-note", "delivery-note"] as const) {
    const html = render(aeSettings({ invoice_design: "zoho", invoice_print_opts: JSON.stringify({ showDueDate: true }) }), futureDoc, kind);
    assert.doesNotMatch(html, /Due Date/, `${kind}: no Due Date row`);
    assert.doesNotMatch(html, /On Receipt/, `${kind}: no On Receipt`);
  }
});
