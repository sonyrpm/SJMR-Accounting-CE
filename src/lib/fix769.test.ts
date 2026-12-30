// Fix 769: receipt print copies. Copy 1 is the receipt as saved (simple when ticked), copies 2..N are the normal receipt; Save PDF stays one page.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { clampReceiptCopies, receiptCopySheets, RECEIPT_MAX_COPIES } from "./simple-receipt.ts";

const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

test("Fix 769: copies are held to a whole number from 1 to 4", () => {
  assert.equal(RECEIPT_MAX_COPIES, 4);
  assert.equal(clampReceiptCopies(undefined), 1);
  assert.equal(clampReceiptCopies(""), 1);
  assert.equal(clampReceiptCopies("abc"), 1);
  assert.equal(clampReceiptCopies(0), 1);
  assert.equal(clampReceiptCopies(-3), 1);
  assert.equal(clampReceiptCopies(2.9), 2);
  assert.equal(clampReceiptCopies("3"), 3);
  assert.equal(clampReceiptCopies(4), 4);
  assert.equal(clampReceiptCopies(9), 4);
});

test("Fix 769: copy 1 is simple only when ticked, every other copy is the normal receipt", () => {
  assert.deepEqual(receiptCopySheets(1, true), [{ simple: true }]);
  assert.deepEqual(receiptCopySheets(3, true), [{ simple: true }, { simple: false }, { simple: false }]);
  assert.deepEqual(receiptCopySheets(3, false), [{ simple: false }, { simple: false }, { simple: false }]);
  assert.equal(receiptCopySheets(9, true).length, 4);
});

test("Fix 769: wiring (preview Copies box, print frame override, print at office, setting, PDF stays one page)", () => {
  const host = read("src/components/print-preview-host.tsx");
  assert.match(host, /aria-label="Copies"/);
  assert.match(host, /receiptDoc \? \(/, "the box is shown for receipts only");
  assert.match(host, /vouchers\?\.receipt\?\.copies/, "starts at the receipt design default");
  assert.match(host, /setCopies\(0\)/, "reset every time the preview opens");
  assert.match(host, /\.\.\.\(print \? copyAlso\(\) : \[\]\)/, "only a print job gets the extra copies, Save PDF does not");
  assert.match(host, /copiesFromPreview=\{receiptDoc \? copyCount : undefined\}/);
  assert.match(host, /data-receipt-copy/);
  const pdf = read("src/lib/pdf-service.ts");
  assert.match(pdf, /simple === false \? "&simple=0"/);
  assert.match(pdf, /printFrameUrl\(part\.kind, part\.id, "", part\.simple\)/);
  const route = read("src/routes/print.$kind.$id.tsx");
  assert.match(route, /search\.get\("simple"\) === "0"/);
  const office = read("src/components/print-at-office.tsx");
  assert.match(office, /copiesFromPreview \? 1 :/, "the printer is told 1 copy: the pages are already in the job");
  assert.match(office, /\{copiesFromPreview \? null : <label/);
  assert.doesNotMatch(read("src/routes/_authed/settings.tsx"), /receipt_print_copies/, "the default lives in the voucher design, not in Settings");
  assert.match(read("src/components/print-preview-host.tsx"), /parseDocLayouts\(settings\?\.invoice_doc_layouts\)\.vouchers\?\.receipt\?\.copies/);
  const card = read("src/components/voucher-design-card.tsx");
  assert.match(card, /aria-label="Default copies when printing a receipt"/);
  assert.match(card, /kind === "receipt" \? \(\s*<label/, "receipts only");
});

test("Fix 769: voucher design keeps the stamp, signature and customer copy choices", async () => {
  const { parseVoucherDesign } = await import("./voucher-design.ts");
  assert.deepEqual(
    { s: parseVoucherDesign({ enabled: true }).showStamp, g: parseVoucherDesign({ enabled: true }).showSignature, c: parseVoucherDesign({ enabled: true }).customerCopy },
    { s: undefined, g: undefined, c: undefined },
    "older saved designs print both and no mark",
  );
  const d = parseVoucherDesign({ enabled: true, showStamp: false, showSignature: true, customerCopy: true, customerCopyText: " Client copy " });
  assert.equal(d.showStamp, false);
  assert.equal(d.showSignature, true);
  assert.equal(d.customerCopy, true);
  assert.equal(d.customerCopyText, "Client copy");
  const card = read("src/components/voucher-design-card.tsx");
  assert.match(card, /aria-label="Print the company stamp"/);
  assert.match(card, /aria-label="Print the signature picture"/);
  assert.match(card, /aria-label="Customer copy mark"/);
});

test("Fix 769: a voucher signature picture is kept only when it is an image", async () => {
  const { parseVoucherDesign } = await import("./voucher-design.ts");
  assert.equal(parseVoucherDesign({ signatureUrl: "data:image/png;base64,AAAA" }).signatureUrl, "data:image/png;base64,AAAA");
  assert.equal(parseVoucherDesign({ signatureUrl: "javascript:alert(1)" }).signatureUrl, undefined);
  assert.equal(parseVoucherDesign({ signatureUrl: "https://example.test/a.png" }).signatureUrl, undefined);
  assert.match(read("src/lib/server/user-signature.ts"), /signature_user_own: true/);
});

test("Fix 769: the default copies of a receipt design are kept only as 2 to 4 (1 is the start anyway)", async () => {
  const { parseVoucherDesign } = await import("./voucher-design.ts");
  const { parseDocLayouts } = await import("./doc-layouts.ts");
  assert.equal(parseVoucherDesign({ copies: 3 }).copies, 3);
  assert.equal(parseVoucherDesign({ copies: 1 }).copies, undefined);
  assert.equal(parseVoucherDesign({ copies: 9 }).copies, undefined);
  assert.equal(parseVoucherDesign({ copies: "3" }).copies, undefined);
  // saved while the custom design is switched off: still read by the preview
  assert.equal(parseDocLayouts({ vouchers: { receipt: { enabled: false, copies: 2 } } }).vouchers?.receipt?.copies, 2);
});
