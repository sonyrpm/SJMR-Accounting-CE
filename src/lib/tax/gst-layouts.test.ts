import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  bankLinesWithoutUpi,
  displayTaxLines,
  gstPan,
  isGstLayout,
  paginateGst,
  summarizeGstTax,
  summaryComponents,
  totalTaxOf,
  upiFromBank,
  upiPayUri,
  type GstSummaryLine,
} from "../gst-layouts.ts";
import { buildGstModel, isGstSheetKind } from "../gst-sheet-model.ts";
import { asLayout, INVOICE_LAYOUTS, parsePrintOpts, type PrintDoc } from "../invoice-theme.ts";
import type { Setting } from "../types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// A bill with two rates: 5% (2.5 + 2.5) and 18% (9 + 9), same state.
const lines: GstSummaryLine[] = [
  { hsnCode: "1006", amount: 1000, vatAmount: 50, taxParts: [
    { component: "CGST", rate: 2.5, taxable: 1000, amount: 25 },
    { component: "SGST", rate: 2.5, taxable: 1000, amount: 25 },
  ] },
  { hsnCode: "8517", amount: 2000, vatAmount: 360, taxParts: [
    { component: "CGST", rate: 9, taxable: 2000, amount: 180 },
    { component: "SGST", rate: 9, taxable: 2000, amount: 180 },
  ] },
  { hsnCode: "8517", amount: 500, vatAmount: 90, taxParts: [
    { component: "CGST", rate: 9, taxable: 500, amount: 45 },
    { component: "SGST", rate: 9, taxable: 500, amount: 45 },
  ] },
];

test("the tax summary groups by HSN and rate and adds up to the stored tax", () => {
  const rows = summarizeGstTax(lines);
  assert.equal(rows.length, 2);
  const r5 = rows.find((r) => r.hsn === "1006");
  const r18 = rows.find((r) => r.hsn === "8517");
  assert.ok(r5 && r18);
  assert.equal(r5.ratePct, 5);
  assert.equal(r18.ratePct, 18);
  assert.equal(r18.taxable, 2500);
  assert.equal(r18.totalTax, 450);
  assert.deepEqual(r18.parts.map((p) => [p.component, p.amount]), [["CGST", 225], ["SGST", 225]]);
  assert.equal(rows.reduce((s, r) => s + r.totalTax, 0), 500);
  assert.deepEqual(summaryComponents(rows), ["CGST", "SGST"]);
});

test("a bill between states shows IGST in the summary; a line without parts keeps its own rate", () => {
  const rows = summarizeGstTax([
    { hsnCode: "9954", amount: 100, vatAmount: 18, taxParts: [{ component: "IGST", rate: 18, taxable: 100, amount: 18 }] },
    { hsnCode: "", amount: 50, vatAmount: 0, vatRate: 0 },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(summaryComponents(rows), ["IGST"]);
  assert.equal(rows.find((r) => r.hsn === "")?.ratePct, 0);
});

test("combined tax rows give one GST row with the same total; expanded keeps the books' rows", () => {
  const rows = [{ label: "CGST 9%", amount: 180 }, { label: "SGST 9%", amount: 180 }];
  assert.deepEqual(displayTaxLines(rows, "expanded"), rows);
  assert.deepEqual(displayTaxLines(rows, "combined"), [{ label: "GST 18%", amount: 360 }]);
  assert.deepEqual(displayTaxLines([{ label: "CGST", amount: 205 }, { label: "SGST", amount: 205 }], "combined"), [{ label: "GST", amount: 410 }]);
  assert.deepEqual(displayTaxLines([{ label: "IGST 18%", amount: 36 }], "combined"), [{ label: "IGST 18%", amount: 36 }]);
  assert.equal(totalTaxOf(rows), 360);
});

test("PAN comes from the GSTIN; UPI id from the bank details", () => {
  assert.equal(gstPan("27AAPFU0939F1ZV"), "AAPFU0939F");
  assert.equal(gstPan("not a gstin"), "");
  assert.equal(gstPan(null), "");
  const bank = "Bank: Example Bank\nUPI: shop@examplebank\nIFSC: EXAM0000001";
  assert.equal(upiFromBank(bank), "shop@examplebank");
  assert.equal(upiFromBank("Bank: X\nUPI ID - a.b@okx"), "a.b@okx");
  assert.equal(upiFromBank("Bank: X"), "");
  assert.deepEqual(bankLinesWithoutUpi(bank), ["Bank: Example Bank", "IFSC: EXAM0000001"]);
  const uri = upiPayUri({ upiId: "shop@examplebank", payee: "Shop & Sons", amount: 236, note: "INV 1" });
  assert.equal(uri, "upi://pay?pa=shop%40examplebank&pn=Shop%20%26%20Sons&am=236.00&cu=INR&tn=INV%201");
});

test("pages: every row is placed once, in order; the last page carries the totals room", () => {
  const items = Array.from({ length: 90 }, (_, i) => ({ description: `Item ${i + 1} ${"x".repeat(i % 3 === 0 ? 70 : 10)}`, extraDesc: "" }));
  const o = { midMm: 190, lastMm: 90, fontPt: 9, charsPerLine: 40 };
  const pages = paginateGst(items, o);
  assert.ok(pages.length >= 3);
  assert.deepEqual(pages.flatMap((p) => p.items), items);
  assert.equal(pages.filter((p) => p.isLast).length, 1);
  assert.equal(pages[pages.length - 1].isLast, true);
  assert.ok(pages[pages.length - 1].items.length >= 1);
  assert.deepEqual(pages.map((p) => p.startNo), pages.map((_, i) => pages.slice(0, i).reduce((n, p) => n + p.items.length, 0)));
  assert.equal(paginateGst([], o).length, 1);
  assert.equal(paginateGst(items.slice(0, 3), o).length, 1);
});

const settings = {
  company_name: "Shop & Sons",
  vat_trn: "27AAPFU0939F1ZV",
  state_code: "27",
  currency: "INR",
  currency_symbol: "INR",
  invoice_print_opts: "",
  bank_details: "Bank: Example Bank\nUPI: shop@examplebank",
} as unknown as Setting;

function doc(extra: Partial<PrintDoc> = {}): PrintDoc {
  return {
    no: "INV-1",
    date: "2026-10-11",
    customerName: "Buyer Ltd",
    customerTrn: "24AAACB1234C1Z5",
    subtotal: 3500,
    discount: 0,
    vatAmount: 410,
    totalAmount: 3910,
    placeOfSupplyName: "Gujarat",
    placeOfSupplyCode: "24",
    taxLines: [{ label: "CGST", amount: 205 }, { label: "SGST", amount: 205 }],
    items: [
      { description: "Rice", hsnCode: "1006", extraDesc: "Basmati · HSN/SAC 1006", quantity: 10, unitPrice: 100, amount: 1000, vatAmount: 50, vatRate: 5, taxParts: lines[0].taxParts },
      { description: "Phone", hsnCode: "8517", extraDesc: "HSN/SAC 8517", quantity: 1, unitPrice: 2500, amount: 2500, vatAmount: 360, vatRate: 18, taxParts: [
        { component: "CGST", rate: 9, taxable: 2500, amount: 225 }, { component: "SGST", rate: 9, taxable: 2500, amount: 225 },
      ] },
    ],
    ...extra,
  } as PrintDoc;
}

test("the sheet model: title, copy label, PAN, place, words in rupees, summary only for several rates", () => {
  const m = buildGstModel("invoice", "gst-sample1", settings, doc());
  assert.equal(m.title, "TAX INVOICE");
  assert.equal(m.copyLabel, "ORIGINAL FOR RECIPIENT");
  assert.equal(m.companyPan, "AAPFU0939F");
  assert.equal(m.placeText, "Gujarat ( 24 )");
  assert.equal(m.companyStateText, "Maharashtra, Code : 27");
  assert.match(m.words, /RUPEES ONLY$/);
  assert.equal(m.showSummary, true, "two different rates");
  assert.equal(m.upiId, "shop@examplebank");
  assert.match(m.upiUri, /^upi:\/\/pay\?pa=shop%40examplebank/);
  assert.deepEqual(m.bank, ["Bank: Example Bank"]);
  assert.equal(m.pages.length, 1);
  assert.equal(m.pages[0].items[0].extra, "Basmati", "the HSN tail leaves the extra text (it has its own column)");
  assert.equal(m.fmt(1234567.5), "12,34,567.50");
  const one = buildGstModel("invoice", "gst-sample1", settings, doc({ items: [doc().items[0]] }));
  assert.equal(one.showSummary, false, "one rate: no summary unless asked");
});

test("options: combined rows, summary always, no QR, own copy label; credit note and quotation titles", () => {
  const withOpts = { ...settings, invoice_print_opts: JSON.stringify({ gstTaxDisplay: "combined", gstTaxSummary: false, gstShowQr: false, gstCopyLabel: "DUPLICATE FOR TRANSPORTER" }) } as Setting;
  const m = buildGstModel("invoice", "gst-tally", withOpts, doc());
  assert.deepEqual(m.taxRows, [{ label: "GST", amount: 410 }]);
  assert.equal(m.totalTax, 410);
  assert.equal(m.showSummary, false);
  assert.equal(m.upiUri, "");
  assert.equal(m.copyLabel, "DUPLICATE FOR TRANSPORTER");
  assert.equal(buildGstModel("credit-note", "gst-sample1", settings, doc()).title, "CREDIT NOTE");
  assert.equal(buildGstModel("credit-note", "gst-sample1", settings, doc()).copyLabel, "");
  assert.equal(buildGstModel("quotation", "gst-sample1", settings, doc()).upiUri, "");
  assert.deepEqual(parsePrintOpts(JSON.stringify({ gstDeclaration: "A\u0001B\nC" })).gstDeclaration, "AB\nC");
});

test("wiring: layouts are for India only; the UAE layouts and other documents are untouched", () => {
  assert.equal(asLayout("gst-sample1"), "gst-sample1");
  assert.equal(asLayout("gst-tally"), "gst-tally");
  assert.equal(isGstLayout("gst-zoho"), true);
  assert.equal(isGstLayout("tally"), false);
  for (const l of INVOICE_LAYOUTS) assert.equal(Boolean(l.india), isGstLayout(l.id), `${l.id}: only gst-* layouts are India layouts`);
  assert.equal(isGstSheetKind("invoice"), true);
  assert.equal(isGstSheetKind("receipt"), false);
  assert.equal(isGstSheetKind("purchase"), false);
  const sheet = read("src/components/print-sheet.tsx");
  assert.ok(sheet.includes("isGstLayout(layout) && !isGstSheetKind(kind) ? \"tally\" : drawnLayout(layout)"));
  assert.ok(sheet.includes("function ClassicPrintSheet("));
  const design = read("src/routes/_authed/invoice-design.tsx");
  // Fix 90: the list uses one rule for both countries (layout-books.test.ts); a saved layout of the other kind is no longer shown
  assert.ok(design.includes("layoutAllowed(opt.id, indiaBooks, generalBooks)"));
  const page = read("src/components/print/gst/gst-sheet.tsx");
  assert.ok(page.includes("invoice-a4 invoice-page"));
  assert.ok(page.includes("data-print-ready"));
});

test("Corporate GST: offered to India, own file, pages never exceed the budget, sample 2 stays hidden", () => {
  const zoho = INVOICE_LAYOUTS.find((l) => l.id === "gst-zoho");
  const s2 = INVOICE_LAYOUTS.find((l) => l.id === "gst-sample2");
  assert.ok(zoho && zoho.india && !zoho.hidden);
  assert.ok(s2 && s2.hidden, "Sample 2 stays hidden until its sample bill is built");
  const many = doc({ items: Array.from({ length: 80 }, (_, i) => ({ ...doc().items[i % 2], description: `Item ${i + 1} ${"y".repeat(i % 3 === 0 ? 70 : 8)}` })) });
  const m = buildGstModel("invoice", "gst-zoho", settings, many);
  assert.ok(m.pages.length >= 3);
  assert.deepEqual(m.pages.flatMap((p) => p.items.map((it) => it.sn)), many.items.map((_, i) => i + 1));
  assert.equal(m.pages.filter((p) => p.isLast).length, 1);
  assert.ok(read("src/components/print/gst/gst-sheet.tsx").includes('layout === "gst-zoho"'));
  assert.ok(read("src/components/print/gst/gst-zoho.tsx").includes("export function CorporateGstPage"));
});

test("Professional: listed for India, per-line taxable value and tax, reverse-charge line, mandatory fields always printed", async () => {
  const pro = INVOICE_LAYOUTS.find((l) => l.id === "gst-professional");
  assert.ok(pro && pro.india && !pro.hidden && pro.label === "Professional");
  const m = buildGstModel("invoice", "gst-professional", settings, doc());
  assert.deepEqual(m.pages[0].items.map((it) => [it.taxable, it.tax, it.lineTotal]), [[1000, 50, 1050], [2500, 450, 2950]]);
  assert.equal(m.reverseCharge, false);
  const rc = buildGstModel("invoice", "gst-professional", settings, doc({ reverseCharge: true }));
  assert.equal(rc.reverseCharge, true);
  const { toSheet } = await import("../print-doc.ts");
  assert.equal(toSheet("invoice", { invoiceNo: "1", vatKind: "REVERSE", items: [] }).reverseCharge, true);
  assert.equal(toSheet("invoice", { invoiceNo: "1", vatKind: "STANDARD", items: [] }).reverseCharge, undefined);
  const src = read("src/components/print/gst/gst-professional.tsx");
  for (const must of ["Reverse charge", "Place of supply", "HSN / SAC", "Taxable value", "GST amount", "GSTIN", "signatory", "doc.no", "settings.company_name", "settings.address"]) assert.ok(src.includes(must), `Professional must print: ${must}`);
  // the optional blocks are guarded, the required ones are not
  assert.ok(src.includes("model.bank.length || model.upiUri") && src.includes("model.showSummary"));
  assert.ok(read("src/components/print/gst/gst-sheet.tsx").includes('layout === "gst-professional"'));
});
