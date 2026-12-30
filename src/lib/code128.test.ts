import assert from "node:assert/strict";
import test from "node:test";
import { labelDocument, labelInnerHtml, labelSize } from "./barcode-label.ts";
import { code128Patterns, encodeCode128 } from "./code128.ts";

test("Code 128 set B encodes A with the standard checksum", () => {
  const encoded = encodeCode128("A");
  assert.deepEqual(encoded.values, [104, 33, 34, 106]);
  assert.equal(code128Patterns().length, 107);
  assert.equal(encoded.bits.startsWith("211412"), false);
  assert.ok(encoded.bits.includes("1"));
});

test("letters, numbers and a hyphen encode; a special character does not", () => {
  const encoded = encodeCode128("AB-12");
  assert.equal(encoded.values[0], 104);
  assert.equal(encoded.values.at(-1), 106);
  assert.throws(() => encodeCode128("café"));
});

test("preview and print use the same label markup and do not invent a discount", () => {
  const size = labelSize("48");
  const inner = labelInnerHtml({
    header: "SALE",
    code: "AB-12",
    line1: "Shelf",
    itemName: "Filter",
    salePrice: "AED 12.00",
    serial: "1 of 5",
  }, size);
  const doc = labelDocument([{ header: "SALE", code: "AB-12", line1: "Shelf" }], "48", "regular");
  assert.match(inner, /class="sjmr-label"/);
  assert.match(doc, /class="sjmr-label"/);
  assert.match(doc, /AB-12/);
  assert.doesNotMatch(inner, /discount/i);
  assert.match(labelDocument([{ code: "AB-12" }], "48", "label"), /@page \{ size: 48mm 24mm/);
});
