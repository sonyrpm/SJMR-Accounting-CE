/**
 * Fix 482: if a printed sheet shows an HSN / HS-code column, the description does not also carry "(HSN/SAC …)".
 * When UAE e-invoicing is on (settings.einvoice_enabled, same rule as useEInvoiceOn), sales documents print that
 * column automatically in every Classic layout, even if the design hid it, and the suffix is never shown.
 * Display only: toSheet still appends the tail, and saved line data / the e-invoice file are unchanged.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invoiceTableCols, INVOICE_LAYOUTS, parsePrintOpts, type PrintDoc } from "./invoice-theme.ts";
import { toSheet } from "./print-doc.ts";
import {
  classicShowsHsnColumn,
  printForcesHsnColumn,
  printOptsWithForcedHsn,
  sheetPrintOpts,
  stripDuplicateHsnFromPrintLine,
  stripHsnFromDescription,
  stripHsnFromExtra,
} from "./print-hsn-desc.ts";
import { buildGstModel } from "./gst-sheet-model.ts";
import type { Setting } from "./types.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UAE_LAYOUTS = INVOICE_LAYOUTS.filter((l) => !l.india).map((l) => l.id);
const SALES_KINDS = ["invoice", "proforma", "quotation", "credit-note", "debit-note"] as const;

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
    einvoice_enabled: false,
    invoice_design: "zoho",
    invoice_lang: "en",
    invoice_text_size: "small",
    show_tally2_total_row: true,
    ...over,
  } as unknown as Setting;
}

function fzLine(over: Record<string, unknown> = {}) {
  return {
    description: "USB-C Cable 1m",
    extraDesc: "",
    hsnCode: "480256",
    unit: "PCS",
    quantity: 1,
    unitPrice: 10.1,
    amount: 10.1,
    vatAmount: 0.51,
    vatRate: 5,
    ...over,
  };
}

function fzDoc(kind = "invoice", itemOver: Record<string, unknown> = {}) {
  return toSheet(kind, {
    invoiceNo: "FZ-INV/2026/0049",
    invoiceDate: "2026-11-25",
    proformaNo: "FZ-INV/2026/0049",
    proformaDate: "2026-11-25",
    quotationNo: "FZ-INV/2026/0049",
    quotationDate: "2026-11-25",
    creditNoteNo: "FZ-INV/2026/0049",
    creditDate: "2026-11-25",
    debitNoteNo: "FZ-INV/2026/0049",
    debitDate: "2026-11-25",
    poNo: "FZ-INV/2026/0049",
    poDate: "2026-11-25",
    billNo: "FZ-INV/2026/0049",
    billDate: "2026-11-25",
    customerName: "Noor Electronics",
    customerTrn: "134567890123003",
    subtotal: 10.1,
    discount: 0,
    vatAmount: 0.51,
    totalAmount: 10.61,
    vatKind: "STANDARD",
    items: [fzLine(itemOver)],
  });
}

test("Fix 482: strip helpers drop only the matching HSN/SAC tail, never mid-text or a different code", () => {
  assert.equal(stripHsnFromExtra("HSN/SAC 480256", "480256"), "");
  assert.equal(stripHsnFromExtra("5 micron · HSN/SAC 480256", "480256"), "5 micron");
  assert.equal(stripHsnFromExtra("Colour notes", "480256"), "Colour notes");
  assert.equal(stripHsnFromDescription("USB-C Cable 1m (HSN/SAC 480256)", "480256"), "USB-C Cable 1m");
  assert.equal(stripHsnFromDescription("USB-C Cable 1m (HSN/SAC 480256) spare", "480256"), "USB-C Cable 1m (HSN/SAC 480256) spare");
  assert.equal(stripHsnFromDescription("USB-C Cable 1m (HSN/SAC 999999)", "480256"), "USB-C Cable 1m (HSN/SAC 999999)");
  const kept = stripDuplicateHsnFromPrintLine({ description: "USB-C Cable 1m", extraDesc: "HSN/SAC 480256", hsnCode: "480256" });
  assert.deepEqual({ description: kept.description, extraDesc: kept.extraDesc }, { description: "USB-C Cable 1m", extraDesc: "" });
});

test("Fix 482: toSheet still appends HSN/SAC to extraDesc (saved print model / e-invoice path unchanged)", () => {
  const sheet = fzDoc();
  assert.equal(sheet.items[0].description, "USB-C Cable 1m");
  assert.equal(sheet.items[0].extraDesc, "HSN/SAC 480256");
  assert.equal(sheet.items[0].hsnCode, "480256");
});

test("Fix 482: the forced column keys on settings.einvoice_enabled with UAE tax rules (useEInvoiceOn)", () => {
  assert.equal(printForcesHsnColumn("invoice", { tax_regime: "AE", einvoice_enabled: true }), true);
  assert.equal(printForcesHsnColumn("invoice", { tax_regime: "AE", einvoice_enabled: false }), false);
  assert.equal(printForcesHsnColumn("invoice", { tax_regime: "AE", einvoice_enabled: null }), false);
  assert.equal(printForcesHsnColumn("invoice", { tax_regime: "IN", einvoice_enabled: true }), false);
  assert.equal(printForcesHsnColumn("purchase", { tax_regime: "AE", einvoice_enabled: true }), false);
  assert.equal(printForcesHsnColumn("purchase-order", { tax_regime: "AE", einvoice_enabled: true }), false);
  assert.equal(printForcesHsnColumn("delivery-note", { tax_regime: "AE", einvoice_enabled: true }), false);
  for (const kind of SALES_KINDS) {
    assert.equal(printForcesHsnColumn(kind, { tax_regime: "AE", einvoice_enabled: true }), true, kind);
  }
  const hidden = parsePrintOpts("{}");
  assert.ok(!invoiceTableCols("zoho", hidden).includes("extra"), "zoho has no HSN column by default");
  const forced = printOptsWithForcedHsn("invoice", { tax_regime: "AE", einvoice_enabled: true }, hidden);
  assert.equal(forced.extraColOn, true);
  assert.equal(forced.extraColSource, "hs");
  assert.ok(invoiceTableCols("zoho", forced).includes("extra"));
  assert.ok(!invoiceTableCols("zoho", printOptsWithForcedHsn("invoice", { tax_regime: "AE", einvoice_enabled: false }, hidden)).includes("extra"));
  const userHs = parsePrintOpts(JSON.stringify({ extraColOn: true, extraColSource: "hs" }));
  assert.ok(classicShowsHsnColumn("invoice", userHs));
  assert.ok(!classicShowsHsnColumn("invoice", hidden));
  assert.ok(classicShowsHsnColumn("invoice", hidden, {}, { tax_regime: "AE", einvoice_enabled: true }));
  assert.ok(!classicShowsHsnColumn("delivery-note", userHs, { deliveryNote: true }, { tax_regime: "AE", einvoice_enabled: true }));
  for (const layout of UAE_LAYOUTS) {
    assert.ok(invoiceTableCols(layout, sheetPrintOpts("invoice", { tax_regime: "AE", einvoice_enabled: true, invoice_print_opts: "{}" })).includes("extra"), layout);
  }
});

test("Fix 482: GST model already has an HSN column, so the tail leaves both extra and a saved description suffix", () => {
  const settings = {
    company_name: "Seller",
    vat_trn: "27AAPFU0939F1Z5",
    state_code: "27",
    currency: "INR",
    tax_regime: "IN",
    invoice_design: "gst-sample1",
    bank_details: "Bank: Example Bank",
  } as Setting;
  const doc = {
    no: "INV-1",
    date: "2026-10-11",
    customerName: "Buyer Ltd",
    subtotal: 1000,
    vatAmount: 50,
    totalAmount: 1050,
    taxLines: [{ label: "CGST", amount: 25 }, { label: "SGST", amount: 25 }],
    items: [{
      description: "Rice (HSN/SAC 1006)",
      hsnCode: "1006",
      extraDesc: "Basmati · HSN/SAC 1006",
      quantity: 10,
      unitPrice: 100,
      amount: 1000,
      vatAmount: 50,
      vatRate: 5,
      taxParts: [
        { component: "CGST", rate: 2.5, taxable: 1000, amount: 25 },
        { component: "SGST", rate: 2.5, taxable: 1000, amount: 25 },
      ],
    }],
  } as PrintDoc;
  const m = buildGstModel("invoice", "gst-sample1", settings, doc);
  assert.equal(m.pages[0].items[0].display, "Rice");
  assert.equal(m.pages[0].items[0].extra, "Basmati");
  assert.equal(m.pages[0].items[0].hsnCode, "1006");
  assert.equal(doc.items[0].description, "Rice (HSN/SAC 1006)", "the stored description is not rewritten");
});

test("Fix 482: PrintSheet renders the HS column and drops the description suffix when the column is shown or e-invoicing is on", async (t) => {
  const { rolldown } = await import("rolldown");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");

  const dir = fs.mkdtempSync(path.join(ROOT, ".fix482-print-"));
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

  const render = (kind: string, settings: Setting, doc: PrintDoc) =>
    renderToStaticMarkup(createElement(PrintSheet, { kind, settings, doc }));

  const doc = fzDoc();
  const savedSuffixDoc = fzDoc("invoice", { description: "USB-C Cable 1m (HSN/SAC 480256)" });

  // Fix 892: e-invoicing off, no HSN column: no code after the item name in any UAE layout; real extra text stays
  const offNoCol = render("invoice", aeSettings({ invoice_design: "zoho", einvoice_enabled: false, invoice_print_opts: "{}" }), doc);
  assert.match(offNoCol, /USB-C Cable 1m/); assert.doesNotMatch(offNoCol, /HSN\/SAC|480256/);
  for (const layout of UAE_LAYOUTS) for (const kind of SALES_KINDS) {
    const html = render(kind, aeSettings({ invoice_design: layout, einvoice_enabled: false, invoice_print_opts: "{}" }), fzDoc(kind));
    assert.doesNotMatch(html, /HSN\/SAC|480256/, `${layout} ${kind}`);
  }
  assert.match(render("invoice", aeSettings({ invoice_design: "newcw", einvoice_enabled: false }), fzDoc("invoice", { extraDesc: "5 micron" })), /5 micron/);
  assert.match(render("delivery-note", { ...aeSettings({ invoice_design: "tally" }), tax_regime: "IN" }, fzDoc("delivery-note")), /HSN\/SAC 480256/, "India keeps it");
  assert.doesNotMatch(offNoCol, /HS Code/);

  // E-invoicing off, user turned the HS column on: suffix leaves the description, code is in the column
  const offWithCol = render("invoice", aeSettings({
    invoice_design: "zoho",
    einvoice_enabled: false,
    invoice_print_opts: JSON.stringify({ extraColOn: true, extraColSource: "hs" }),
  }), doc);
  assert.match(offWithCol, /HS Code/);
  assert.match(offWithCol, /480256/);
  assert.doesNotMatch(offWithCol, /HSN\/SAC/);
  assert.match(offWithCol, /USB-C Cable 1m/);

  // E-invoicing on: every Classic UAE layout shows the column even when the design hid it, and never the suffix
  for (const layout of UAE_LAYOUTS) {
    const html = render("invoice", aeSettings({ invoice_design: layout, einvoice_enabled: true, invoice_print_opts: "{}" }), doc);
    assert.match(html, /HS Code/, `${layout}: e-invoicing on adds the HS column`);
    assert.match(html, /480256/, `${layout}: the code prints in the column`);
    assert.doesNotMatch(html, /HSN\/SAC/, `${layout}: the description does not repeat HSN/SAC`);
  }

  // A saved description that literally ends with "(HSN/SAC 480256)" is stripped only when the column is shown
  const savedOn = render("invoice", aeSettings({ invoice_design: "zoho", einvoice_enabled: true }), savedSuffixDoc);
  assert.doesNotMatch(savedOn, /HSN\/SAC/);
  assert.match(savedOn, /USB-C Cable 1m/);
  const savedOff = render("invoice", aeSettings({ invoice_design: "zoho", einvoice_enabled: false, invoice_print_opts: "{}" }), savedSuffixDoc);
  assert.match(savedOff, /\(HSN\/SAC 480256\)/);

  // Other sales document types, Trade / Standard, pick up the forced column when e-invoicing is on
  for (const kind of SALES_KINDS) {
    const html = render(kind, aeSettings({ invoice_design: "newcw", einvoice_enabled: true }), fzDoc(kind));
    assert.match(html, /HS Code/, `${kind}: forced HS column`);
    assert.doesNotMatch(html, /HSN\/SAC/, `${kind}: no suffix`);
  }

  // Purchase, purchase order and delivery note are not forced; and carry no code either (Fix 892)
  for (const kind of ["purchase", "purchase-order", "delivery-note"] as const) {
    const html = render(kind, aeSettings({ invoice_design: "zoho", einvoice_enabled: true, invoice_print_opts: "{}" }), fzDoc(kind));
    assert.doesNotMatch(html, /HS Code/, `${kind}: e-invoicing does not force the column`);
    assert.doesNotMatch(html, /HSN\/SAC/, `${kind}: no code in the description`);
  }
});
