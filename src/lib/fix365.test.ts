import { test } from "node:test";
import assert from "node:assert/strict";
import { applySandbox } from "./gst-sandbox.ts";

const intra = {
  SellerDtls: { Gstin: "32AAACS1234A1Z5", Stcd: "32", Pin: 682001 },
  BuyerDtls: { Gstin: "32AAACC5678G1ZR", Stcd: "32", Pos: "32", Pin: 682016 },
  ValDtls: { CgstVal: 9, SgstVal: 9, IgstVal: 0 },
};

test("Fix 365: test seller gets its own state and pincode, test buyer of the same state keeps CGST + SGST consistent", () => {
  const r = applySandbox(intra, { sellerGstin: "29AAGCB1286Q000", buyerGstin: "29AWGPV7107B1Z1" });
  assert.deepEqual(r.problems, []);
  assert.equal(r.doc.SellerDtls?.Stcd, "29");
  assert.equal(r.doc.SellerDtls?.Pin, 560001);
  assert.equal(r.doc.BuyerDtls?.Gstin, "29AWGPV7107B1Z1");
  assert.equal(r.doc.BuyerDtls?.Pos, "29");
  assert.equal(r.doc.BuyerDtls?.Pin, 560001);
  assert.equal(intra.SellerDtls.Stcd, "32", "the saved document is not changed");
});

test("Fix 365: a CGST + SGST invoice cannot use a buyer of another state, nor stay with a Kerala buyer", () => {
  assert.equal(applySandbox(intra, { sellerGstin: "29AAGCB1286Q000", buyerGstin: "27AAACX1111A1Z1" }).problems.length, 1);
  assert.equal(applySandbox(intra, { sellerGstin: "29AAGCB1286Q000" }).problems.length, 1);
});

test("Fix 365: an IGST invoice needs a buyer of another state; Live is never changed (no call)", () => {
  const inter = { ...intra, BuyerDtls: { ...intra.BuyerDtls, Stcd: "27", Pos: "27" }, ValDtls: { CgstVal: 0, SgstVal: 0, IgstVal: 18 } };
  assert.equal(applySandbox(inter, { sellerGstin: "29AAGCB1286Q000", buyerGstin: "29AWGPV7107B1Z1" }).problems.length, 1);
  assert.deepEqual(applySandbox(inter, { sellerGstin: "29AAGCB1286Q000", buyerGstin: "27AAACX1111A1Z1" }).problems, []);
});
