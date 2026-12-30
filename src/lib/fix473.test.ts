// Fix 473: a received e-invoice with hex character references (&#xE9;) is read correctly, and a reference to a value XML does
// not allow (above U+10FFFF, a surrogate, zero) no longer stops the reading: it becomes U+FFFD.
import test from "node:test";
import assert from "node:assert/strict";
import { buildPintAe, type PintDoc } from "./tax/packs/ae/pint-ae.ts";
import { charRef, parseInbound } from "./einvoice-inbound.ts";

const seller = { name: "SELLERNAME", tradeName: "S", trn: "100234567890003", address: "Office 12", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah DED" };
const buyer = { name: "Our Company LLC", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const doc: PintDoc = {
  kind: "invoice", no: "GP-1", issueDate: "2026-11-20", issueTime: "09:30:00", dueDate: "2026-12-20", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
  seller, buyer, roundOff: 0, storedTotal: 105,
  lines: [{ name: "Pump", description: "Pump", quantity: 1, unitCode: "C62", gross: 100, discount: 0, vat: 5, ratePct: 5, category: "S", isService: false, hsCode: "84137000" }],
} as PintDoc;
const xml = buildPintAe(doc).xml;
const withName = (encoded: string) => xml.split("SELLERNAME").join(encoded);

test("Fix 473: hex and decimal references are decoded", () => {
  assert.equal(parseInbound(withName("Caf&#xE9; &#233; &#X41;rabic &#x627;")).sellerName, "Café é Arabic ا");
  assert.equal(parseInbound(withName("Tom &amp;#65; Co")).sellerName, "Tom &#65; Co", "an escaped ampersand is not decoded twice");
});

test("Fix 473: out-of-range or forbidden references do not crash the reading", () => {
  for (const bad of ["&#1114112;", "&#x110000;", "&#99999999999;", "&#xFFFFFFFF;", "&#xD800;", "&#0;", "&#x1;"]) {
    const r = parseInbound(withName(`A${bad}B`));
    assert.equal(r.sellerName, "A\uFFFDB", bad);
    assert.equal(r.number, "GP-1");
  }
});

test("Fix 473: charRef", () => {
  assert.equal(charRef("1F600", true), "😀");
  assert.equal(charRef("10FFFF", true), "\u{10FFFF}");
  assert.equal(charRef("110000", true), "\uFFFD");
  assert.equal(charRef("9", false), "\t");
  assert.equal(charRef("zz", true), "\uFFFD");
});
