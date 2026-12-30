import test from "node:test";
import assert from "node:assert/strict";
import { amountText, buildPintAe, type PintDoc } from "./tax/packs/ae/pint-ae.ts";

// Fix 269. Three points of an outside review of the e-invoice file, checked against the official PINT AE 1.0.4 rules:
// (1) TaxIncludedIndicator inside TaxTotal: the official sample has none; removed (the rules ibr-co-13 / ibr-co-15 give the same answer without it).
// (2) amounts: the official sample writes 10000.00 and 0.00; the price, base amount and the allowance amount now also have two decimals.
// (3) item type G / S: the official Schematron reads cac:CommodityClassification/cbc:CommodityCode = "G" / "S" / "B" (BTAE-13), so it stays as it is.

const party = { name: "A", trn: "100234567890003", address: "Ajman", city: "Ajman", emirate: "AJM", legalId: "1", legalIdType: "TL", legalIdIssuer: "Ajman" };
const buyer = { name: "B", trn: "134567890123003", address: "x", city: "Ajman", emirate: "AJM" };
const doc = (price: number, service = false): PintDoc => ({
  kind: "invoice", no: "1", issueDate: "2026-11-10", issueTime: "10:00:00", dueDate: "2026-11-10", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
  seller: party, buyer, roundOff: 0, storedTotal: Math.round(price * 105) / 100,
  lines: [{ name: "Thing", description: "Thing", quantity: 1, unitCode: "C62", gross: price, discount: 0, vat: Math.round(price * 5) / 100, ratePct: 5, category: "S", isService: service, hsCode: service ? "998313" : "84212120" }],
});

test("an amount is written with at least two decimals", () => {
  assert.equal(amountText(250, 6), "250.00");
  assert.equal(amountText(0, 6), "0.00");
  assert.equal(amountText(19.9, 6), "19.90");
  assert.equal(amountText(12.3456, 6), "12.3456");
  assert.equal(amountText(0.5, 6), "0.50");
});

test("the file has no TaxIncludedIndicator and writes price, base amount and allowance amount with two decimals", () => {
  const xml = buildPintAe(doc(250)).xml;
  assert.ok(xml.length > 0);
  assert.doesNotMatch(xml, /TaxIncludedIndicator/);
  assert.match(xml, /<cbc:PriceAmount currencyID="AED">250\.00<\/cbc:PriceAmount>/);
  assert.match(xml, /<cbc:BaseAmount currencyID="AED">250\.00<\/cbc:BaseAmount>/);
  assert.match(xml, /<cbc:Amount currencyID="AED">0\.00<\/cbc:Amount>/);
  // every amount carries at least two decimals
  const odd = Array.from(xml.matchAll(/currencyID="AED">([0-9.-]+)</g)).map((m) => m[1]).filter((v) => !/\.\d\d/.test(v));
  assert.deepEqual(odd, []);
});

test("the item type stays CommodityCode G (goods) or S (services): that is what the official rule reads", () => {
  assert.match(buildPintAe(doc(100)).xml, /<cac:CommodityClassification>\s*<cbc:CommodityCode>G<\/cbc:CommodityCode>\s*<cbc:ItemClassificationCode listID="HS">84212120<\/cbc:ItemClassificationCode>/);
  assert.match(buildPintAe(doc(100, true)).xml, /<cbc:CommodityCode>S<\/cbc:CommodityCode>/);
  assert.doesNotMatch(buildPintAe(doc(100)).xml, /AE-ItemType/);
});
