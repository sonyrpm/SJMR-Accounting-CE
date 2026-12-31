import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildGstr1, noteLinesFromItems, type GstLine, type GstSaleDoc } from "./packs/in/gstr.ts";
import { DATE_LABELS, GENERATED_LINES, defaultDeclarationFor, DEFAULT_GST_DECLARATION } from "../gst-sheet-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const line = (over: Partial<GstLine>): GstLine => ({ hsn: "847130", description: "Laptop", unit: "NOS", qty: 2, ratePct: 18, taxable: 100000, igst: 0, cgst: 9000, sgst: 9000, lineId: "L1", itemId: "i-laptop", ...over });
const invoiceLines = [
  line({}),
  line({ hsn: "960810", description: "Pen box", qty: 10, taxable: 1000, cgst: 90, sgst: 90, lineId: "L2", itemId: "i-pen" }),
];

test("Fix 351: a credit note that returned one laptop reports the laptop HSN (not a blend with the pens of the same rate)", () => {
  const rows = [{ invoiceItemId: "L1", itemId: "i-laptop", amount: 50000, vatAmount: 9000 }];
  const lines = noteLinesFromItems(invoiceLines, rows, 50000, { igst: 0, cgst: 4500, sgst: 4500 });
  assert.ok(lines);
  assert.equal(lines!.length, 1);
  assert.equal(lines![0].hsn, "847130");
  assert.equal(lines![0].taxable, 50000);
  assert.equal(lines![0].cgst, 4500);
  assert.equal(lines![0].sgst, 4500);
});

test("Fix 351: the item is found by item when the line id is missing and only one invoice line has it; otherwise null (older spread stays)", () => {
  const rows = [{ invoiceItemId: "", itemId: "i-pen", amount: 100, vatAmount: 18 }];
  const lines = noteLinesFromItems(invoiceLines, rows, 100, { igst: 0, cgst: 9, sgst: 9 });
  assert.equal(lines?.[0].hsn, "960810");
  const twice = [...invoiceLines, line({ hsn: "960810", lineId: "L3", itemId: "i-pen" })];
  assert.equal(noteLinesFromItems(twice, rows, 100, { igst: 0, cgst: 9, sgst: 9 }), null);
  assert.equal(noteLinesFromItems(invoiceLines, [{ invoiceItemId: "X", itemId: "nope", amount: 1, vatAmount: 0 }], 1, { igst: 0, cgst: 0, sgst: 0 }), null);
});

test("Fix 351: lines that do not add up to what was posted are not used", () => {
  const rows = [{ invoiceItemId: "L1", itemId: "i-laptop", amount: 50000, vatAmount: 9000 }];
  assert.equal(noteLinesFromItems(invoiceLines, rows, 49000, { igst: 0, cgst: 4500, sgst: 4500 }), null);
  assert.equal(noteLinesFromItems(invoiceLines, rows, 50000, { igst: 0, cgst: 4000, sgst: 4500 }), null);
  assert.equal(noteLinesFromItems(invoiceLines, [], 0, { igst: 0, cgst: 0, sgst: 0 }), null);
});

test("Fix 351: the HSN table shows a service code with UQC NA and no quantity", () => {
  const doc: GstSaleDoc = {
    kind: "INV", number: "2026/1", date: "2026-11-01", value: 5900, buyerGstin: "27AAACH7409R1Z1", buyerName: "B", placeOfSupply: "27", reverseCharge: false, taxKind: "STANDARD",
    lines: [{ hsn: "998313", description: "Installation", unit: "NOS", qty: 1, ratePct: 18, taxable: 5000, igst: 0, cgst: 450, sgst: 450 }, { hsn: "960810", description: "Pen", unit: "NOS", qty: 3, ratePct: 18, taxable: 300, igst: 0, cgst: 27, sgst: 27 }],
  };
  const g = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-11-01", to: "2026-11-30", docs: [doc], cancelledInvoices: 0 });
  const svc = g.hsn.find((h) => h.hsn_sc === "998313")!;
  assert.equal(svc.uqc, "NA");
  assert.equal(svc.qty, 0);
  const goods = g.hsn.find((h) => h.hsn_sc === "960810")!;
  assert.equal(goods.uqc, "NOS");
  assert.equal(goods.qty, 3);
});

test("Fix 351: a credit or debit note does not call itself an invoice (date label, closing line, declaration); a typed declaration still wins", () => {
  assert.equal(DATE_LABELS["credit-note"], "Credit Note Date");
  assert.equal(DATE_LABELS["debit-note"], "Debit Note Date");
  assert.match(GENERATED_LINES["credit-note"], /Credit Note/);
  assert.doesNotMatch(defaultDeclarationFor("credit-note"), /invoice/);
  assert.doesNotMatch(defaultDeclarationFor("debit-note"), /invoice/);
  assert.equal(defaultDeclarationFor("invoice"), DEFAULT_GST_DECLARATION);
  const model = read("src/lib/gst-sheet-model.ts");
  assert.match(model, /opts\.gstDeclaration\?\.trim\(\) \? opts\.gstDeclaration : defaultDeclarationFor\(kind\)/);
  assert.match(read("src/components/print/gst/gst-sample1.tsx"), /<Row label=\{model\.dateLabel\}>/);
  assert.match(read("src/components/print/gst/gst-tally.tsx"), /\{model\.generatedLine\}/);
});

test("Fix 351: discount rows read gross, discount, taxable; note lines come from the returned items", () => {
  const s1 = read("src/components/print/gst/gst-sample1.tsx");
  assert.ok(s1.indexOf("Total before discount") < s1.indexOf("Discount given") && s1.indexOf("Discount given") < s1.indexOf("Taxable Amount"));
  const pro = read("src/components/print/gst/gst-professional.tsx");
  assert.ok(pro.indexOf("Total before discount") < pro.indexOf("<span>Discount</span>") && pro.indexOf("<span>Discount</span>") < pro.indexOf("<span>Taxable value</span>"));
  assert.match(read("src/lib/tax/gst-data.ts"), /noteLinesFromItems\(base, rows, net, comps\)/);
  assert.match(read("src/lib/server/gst-returns.ts"), /noteLinesFromItems\(lines, returned, net, stored\)/);
});

test("Fix 352: the Standard credit note has no empty Delivery Note or Buyer's Order boxes", () => {
  const src = readFileSync("src/components/print/gst/gst-tally.tsx", "utf8");
  assert.ok(/model\.kind === "credit-note" \|\| !v\.doNo \? null : <div className="gt-cell"><span>Delivery Note/.test(src));
  assert.ok(/model\.kind === "credit-note" \|\| !v\.poNo \? null : <div className="gt-cell"><span>Buyer&apos;s Order No\./.test(src));
});
