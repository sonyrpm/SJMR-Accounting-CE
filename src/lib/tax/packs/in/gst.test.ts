import assert from "node:assert/strict";
import test from "node:test";
import { setMoneyDecimals } from "../../../money.ts";
import type { TaxContext } from "../../types.ts";
import { computeGst, isGstSlab, shareDiscount } from "./gst.ts";
import { gstinCheckChar, parseGstin } from "./gstin.ts";
import { GST_STATES, gstState } from "./states.ts";

const ctx = (over: Partial<TaxContext>): TaxContext => ({
  regime: "IN", docType: "invoice", role: "sale", date: "2026-10-11", kind: "STANDARD", discount: 0,
  lines: [{ amount: 1000, ratePct: 18 }], placeOfSupply: "27", originPlace: "27", ...over,
});
const parts = (r: ReturnType<typeof computeGst>) => r.components.map((c) => `${c.component}:${c.direction}:${c.amount}`).join(" ");

test("inside one state the tax is CGST and SGST, each half the rate", () => {
  const r = computeGst(ctx({}));
  assert.equal(r.taxTotal, 180);
  assert.equal(r.total, 1180);
  assert.equal(r.taxable, 1000);
  assert.equal(parts(r), "CGST:OUTPUT:90 SGST:OUTPUT:90");
  assert.deepEqual(r.lines[0].taxes, [{ component: "CGST", ratePct: 9, amount: 90 }, { component: "SGST", ratePct: 9, amount: 90 }]);
  assert.equal(r.regime, "IN");
});

test("between states the tax is IGST at the full rate", () => {
  const r = computeGst(ctx({ placeOfSupply: "29" }));
  assert.equal(parts(r), "IGST:OUTPUT:180");
  assert.equal(r.total, 1180);
});

test("a union territory without a legislature charges UTGST; Delhi, Puducherry and Jammu and Kashmir charge SGST", () => {
  assert.equal(parts(computeGst(ctx({ placeOfSupply: "04", originPlace: "04" }))), "CGST:OUTPUT:90 UTGST:OUTPUT:90");
  assert.equal(parts(computeGst(ctx({ placeOfSupply: "38", originPlace: "38" }))), "CGST:OUTPUT:90 UTGST:OUTPUT:90");
  for (const code of ["07", "34", "01"]) assert.equal(parts(computeGst(ctx({ placeOfSupply: code, originPlace: code }))), "CGST:OUTPUT:90 SGST:OUTPUT:90", code);
});

test("each line has its own rate; a discount reduces the taxable value of every line in proportion", () => {
  const r = computeGst(ctx({ discount: 100, lines: [{ amount: 600, ratePct: 5 }, { amount: 400, ratePct: 18 }, { amount: 200, ratePct: 0 }] }));
  assert.deepEqual(r.lines.map((l) => l.taxable), [550, 366.67, 183.33]);
  assert.deepEqual(r.lines.map((l) => l.discountShare), [50, 33.33, 16.67]);
  assert.equal(r.taxable, 1100);
  assert.equal(parts(r), "CGST:OUTPUT:46.75 SGST:OUTPUT:46.75");
  assert.equal(r.lines[0].taxes[0].amount, 13.75);
  assert.equal(r.lines[1].taxes[0].amount, 33);
  assert.deepEqual(r.lines[2].taxes, []);
  assert.equal(r.total, 1193.5);
});

test("each component of a line is rounded on its own: 33.33 at 5% gives 0.83 CGST and 0.83 SGST", () => {
  const r = computeGst(ctx({ lines: [{ amount: 33.33, ratePct: 5 }] }));
  assert.equal(parts(r), "CGST:OUTPUT:0.83 SGST:OUTPUT:0.83");
  assert.equal(r.taxTotal, 1.66);
  assert.equal(r.total, 34.99);
});

test("zero-rated and exempt supplies carry no tax and need no state", () => {
  for (const kind of ["ZERO", "EXEMPT"]) {
    const r = computeGst(ctx({ kind, placeOfSupply: null, originPlace: null }));
    assert.equal(r.taxTotal, 0, kind);
    assert.equal(r.total, 1000, kind);
    assert.deepEqual(r.components, [], kind);
    assert.equal(r.kind, kind);
  }
});

test("reverse charge: a purchase carries the tax as output and input and the supplier is paid the base; a sale shows none", () => {
  const purchase = computeGst(ctx({ role: "purchase", docType: "purchase", kind: "REVERSE", placeOfSupply: "27", originPlace: "29" }));
  assert.equal(parts(purchase), "IGST:OUTPUT:180 IGST:INPUT:180");
  assert.equal(purchase.total, 1000);
  assert.equal(purchase.taxTotal, 180);
  const sale = computeGst(ctx({ kind: "REVERSE" }));
  assert.equal(sale.taxTotal, 0);
  assert.equal(sale.total, 1000);
  assert.equal(sale.kind, "REVERSE");
});

test("a normal purchase carries the tax as input; the supplier's state comes from the bill", () => {
  const r = computeGst(ctx({ role: "purchase", docType: "purchase", placeOfSupply: "27", originPlace: "27" }));
  assert.equal(parts(r), "CGST:INPUT:90 SGST:INPUT:90");
  assert.equal(r.total, 1180);
});

test("a missing or wrong state is refused, never guessed", () => {
  assert.throws(() => computeGst(ctx({ placeOfSupply: null })), /place of supply must be a GST state code/);
  assert.throws(() => computeGst(ctx({ originPlace: "" })), /state of the supplier must be a GST state code/);
  assert.throws(() => computeGst(ctx({ placeOfSupply: "00" })), /place of supply/);
  assert.throws(() => computeGst(ctx({ lines: [] })), /at least one line/);
  assert.throws(() => computeGst(ctx({ lines: [{ amount: 100, ratePct: -1 }] })), /rate must be a number/);
});

test("discount sharing is exact in the currency unit and never above the amounts", () => {
  assert.deepEqual(shareDiscount([100, 100, 100], 10), [3.34, 3.33, 3.33]);
  assert.deepEqual(shareDiscount([100, 200], 0), [0, 0]);
  assert.deepEqual(shareDiscount([100], 500), [100]);
  assert.deepEqual(shareDiscount([0, 0], 5), [0, 0]);
  const parts3 = shareDiscount([33.33, 66.67, 0.01], 12.34);
  assert.equal(Math.round(parts3.reduce((s, x) => s + x, 0) * 100), 1234);
});

test("rates: 5, 18 and 40 from 22 September 2025; 12 and 28 only before; unknown rates are not slabs", () => {
  assert.equal(isGstSlab(18, "2026-01-01"), true);
  assert.equal(isGstSlab(40, "2026-01-01"), true);
  assert.equal(isGstSlab(12, "2026-01-01"), false);
  assert.equal(isGstSlab(28, "2025-09-22"), false);
  assert.equal(isGstSlab(12, "2025-09-21"), true);
  assert.equal(isGstSlab(28, "2025-09-21"), true);
  assert.equal(isGstSlab(7, "2025-01-01"), false);
});

test("the same calculation works for 0 and 3 decimal currencies", () => {
  try {
    setMoneyDecimals(3);
    const r = computeGst(ctx({ lines: [{ amount: 33.333, ratePct: 5 }] }));
    assert.equal(parts(r), "CGST:OUTPUT:0.833 SGST:OUTPUT:0.833");
    setMoneyDecimals(0);
    const z = computeGst(ctx({ lines: [{ amount: 1000, ratePct: 18 }] }));
    assert.equal(z.taxTotal, 180);
  } finally {
    setMoneyDecimals(2);
  }
});

test("state table: unique codes, known names, union territories marked", () => {
  assert.equal(new Set(GST_STATES.map((s) => s.code)).size, GST_STATES.length);
  assert.equal(gstState("27")?.name, "Maharashtra");
  assert.equal(gstState(" 29 ")?.name, "Karnataka");
  assert.equal(gstState("00"), null);
  assert.equal(gstState(null), null);
  assert.deepEqual(GST_STATES.filter((s) => s.utgst).map((s) => s.code), ["04", "25", "26", "31", "35", "38", "97", "99"]);
});

test("GSTIN: format, state, check character", () => {
  for (const g of ["27AAPFU0939F1ZV", "29AAACH7409R1ZX", "24AAACC1206D1ZM"]) {
    const r = parseGstin(g);
    assert.ok(r.ok, g);
    if (r.ok) assert.equal(gstinCheckChar(g.slice(0, 14)), g[14]);
  }
  const ok = parseGstin(" 27aapfu0939f1zv ");
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value, { gstin: "27AAPFU0939F1ZV", stateCode: "27", pan: "AAPFU0939F" });
  const bad = (g: string) => { const r = parseGstin(g); return r.ok ? "" : r.error; };
  assert.match(bad("27AAPFU0939F1ZW"), /check character is wrong/);
  assert.match(bad("27AAPFU0939F1Z"), /15 characters/);
  assert.match(bad("27AAPFU0939F1AV"), /GSTIN format/);
  assert.match(bad("00AAPFU0939F1ZV"), /State code 00/);
  assert.match(bad(""), /15 characters/);
});

test("the India calculation is a registered tax pack (P5); its meta is registered too", async () => {
  const { PACKS } = await import("../../regime.ts");
  const { PACK_META } = await import("../../meta.ts");
  assert.deepEqual(Object.keys(PACKS), ["AE", "IN", "GEN"]);
  assert.deepEqual(Object.keys(PACK_META), ["AE", "IN", "GEN"]);
});
