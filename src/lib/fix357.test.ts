import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { asCopySet, daysOverdueForEInvoice, emptyGstExtra, gstExtraProblem, hasGstExtra, hasShipTo, hsnDigitsProblem, normalizeGstExtra } from "./gst-extra.ts";
import { buildGstModel } from "./gst-sheet-model.ts";
import { samplePrintDoc } from "./invoice-theme.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 357: extras are trimmed, cut, upper / lower cased and unknown keys dropped", () => {
  const x = normalizeGstExtra({ vehicleNo: " mh 12 ab 1234 ", irn: "AB".repeat(32), shipGstin: " 27aaaaa0000a1z5 ", bogus: "x", shipAddress: "a\r\nb", destination: "x".repeat(500) });
  assert.equal(x.vehicleNo, "MH12AB1234");
  assert.equal(x.irn, "ab".repeat(32));
  assert.equal(x.shipGstin, "27AAAAA0000A1Z5");
  assert.equal((x as Record<string, string>).bogus, undefined);
  assert.equal(x.destination.length, 60);
  assert.equal(hasGstExtra(emptyGstExtra()), false);
  assert.equal(hasGstExtra(x), true);
  assert.equal(hasShipTo(x), true);
  assert.equal(hasShipTo({ eWayNo: "123456789012" }), false);
});

test("Fix 357: plain-words checks of the fields", () => {
  const ok = { ...emptyGstExtra() };
  assert.equal(gstExtraProblem(ok), "");
  assert.match(gstExtraProblem({ ...ok, eWayNo: "12" }), /12 digits/);
  assert.match(gstExtraProblem({ ...ok, irn: "zz" }), /IRN/);
  assert.match(gstExtraProblem({ ...ok, shipGstin: "ABC" }), /GSTIN/);
  assert.match(gstExtraProblem({ ...ok, ackDate: "10/11/2026" }), /date/);
  assert.equal(gstExtraProblem({ ...ok, irn: "a".repeat(64), eWayNo: "123456789012", ackDate: "2026-11-10", shipGstin: "27AAAAA0000A1Z5" }), "");
});

test("Fix 357: 30-day rule, copy set and HSN digit rule", () => {
  assert.equal(daysOverdueForEInvoice("2026-10-01", "2026-10-31"), 0);
  assert.equal(daysOverdueForEInvoice("2026-10-01", "2026-11-01"), 31);
  assert.equal(daysOverdueForEInvoice("bad", "2026-11-01"), 0);
  assert.equal(asCopySet("three"), "three");
  assert.equal(asCopySet("x"), "single");
  assert.equal(hsnDigitsProblem("1234", 6) !== "", true);
  assert.equal(hsnDigitsProblem("123456", 6), "");
  assert.equal(hsnDigitsProblem("12", 0), "");
});

test("Fix 357: the print model carries the extras and the options; a taller header leaves fewer rows on a page", () => {
  const settings = { company_name: "Seller Co", currency: "INR", tax_regime: "IN", invoice_print_opts: JSON.stringify({ gstCopySet: "two", gstHideQtyRate: true }) } as never;
  const items = Array.from({ length: 30 }, (_, i) => ({ description: `Item ${i + 1}`, quantity: 1, unitPrice: 10, amount: 10, vatAmount: 1.8, hsnCode: "9985" }));
  const base = { ...samplePrintDoc(), items, subtotal: 300, vatAmount: 54, totalAmount: 354, taxLines: [{ label: "IGST 18%", amount: 54 }] };
  const plain = buildGstModel("invoice", "gst-tally", settings, base as never);
  const withExtra = buildGstModel("invoice", "gst-tally", settings, { ...base, gstExtra: { ...emptyGstExtra(), shipName: "Ship Co", shipAddress: "Road", dispatchDocNo: "D1", vehicleNo: "XX00XX0000", destination: "City", irn: "a".repeat(64), signedQr: "QR" } } as never);
  assert.equal(plain.copies.length, 2);
  assert.equal(plain.v.col.qty, false);
  assert.equal(plain.v.col.rate, false);
  assert.equal(plain.shipTo, null);
  assert.equal(withExtra.shipTo?.name, "Ship Co");
  assert.equal(withExtra.transport.length, 3);
  assert.equal(withExtra.eInvoice?.qr, "QR");
  assert.ok(withExtra.pages[0].items.length < plain.pages[0].items.length, "the taller header holds fewer rows");
});

test("Fix 357: wiring pins (migration, tables, actions, settings, layout, form)", () => {
  assert.match(read("migrations/0110_gst_extras.sql"), /gst_doc_extra/);
  for (const f of ["desktop/feature-schema.mjs", "desktop/books-server.mjs", "src/lib/data-class.ts"]) assert.match(read(f), /gst_doc_extra/, f);
  assert.match(read("desktop/server-fns-manifest.mjs"), /gst-extra\.getGstExtra/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /gst-extra\.saveGstExtra/);
  assert.match(read("src/lib/books-repair.ts"), /gst_hsn_min_digits/);
  assert.match(read("src/lib/server/sales.ts"), /gstExtra: await loadGstExtra/);
  assert.match(read("src/components/invoice-form.tsx"), /<GstExtraFields/);
  assert.match(read("src/components/print/gst/gst-tally.tsx"), /Consignee \(Ship to\)/);
  assert.match(read("src/routes/_authed/settings.tsx"), /gst_hsn_min_digits/);
  assert.match(read("src/routes/_authed/invoice-design.tsx"), /gstCopySet/);
});
