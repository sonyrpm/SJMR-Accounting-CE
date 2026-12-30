// The plain script runner has no "@/" alias: modules the layout lock script loads must import with relative paths only.
import assert from "node:assert/strict";
import test from "node:test";

test("invoice-theme and the GST layout helpers load without the @/ alias", async () => {
  const theme = await import("../src/lib/invoice-theme.ts");
  const gst = await import("../src/lib/gst-layouts.ts");
  assert.ok(theme.INVOICE_LAYOUTS.some((l) => l.id === "gst-professional"));
  assert.equal(gst.isGstLayout("gst-tally"), true);
  assert.equal(theme.parsePrintOpts(JSON.stringify({ gstCopyLabel: "A\u0001B" })).gstCopyLabel, "AB");
});
