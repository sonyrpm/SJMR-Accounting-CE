import assert from "node:assert/strict";
import test from "node:test";
import { boundedNoteVat, money, money4 } from "./money.ts";
import { masterExportBlock } from "./module-flags.ts";

test("money rounds half away from zero", () => {
  assert.equal(money(80.3 * 0.05), 4.02);
  assert.equal(money(4.1 * 0.05), 0.21);
  assert.equal(money(0.3 * 0.05), 0.02);
  assert.equal(money(10000.3 * 0.05), 500.02);
  assert.equal(money(-2.675), -2.68);
  assert.equal(money4(1.00005), 1.0001);
  let mismatches = 0;
  for (let fils = 1; fils <= 20_000_000; fils += 1) {
    const product = fils * 5;
    const q = Math.trunc(product / 100);
    const rem = product % 100;
    const expected = (rem >= 50 ? q + 1 : q) / 100;
    if (money((fils / 100) * 0.05) !== expected) mismatches += 1;
  }
  assert.equal(mismatches, 0);
});

test("credit and debit note VAT stays inside the amount", () => {
  assert.equal(boundedNoteVat(100, 5, "STANDARD"), 5);
  assert.equal(boundedNoteVat(100, 40, "ZERO"), 0);
  assert.equal(boundedNoteVat(100, 40, "EXEMPT"), 0);
  assert.throws(() => boundedNoteVat(100, 101, "STANDARD"), /VAT amount is not valid/);
  assert.throws(() => boundedNoteVat(100, -1, "STANDARD"), /VAT amount is not valid/);
});

test("table export uses the same role and PIN gate as the Excel export", () => {
  assert.equal(masterExportBlock("SUPERADMIN", true, "", "customers"), "");
  assert.equal(masterExportBlock("ADMIN", true, "{\"customers\":true}", "customers"), "pin");
  assert.equal(masterExportBlock("ADMIN", true, "", "customers"), "pin", "Community Edition: the administrator may always export, with the PIN");
  assert.equal(masterExportBlock("VIEWER", true, "{\"customers\":true}", "customers"), "Export to Excel is available to the administrator");
  assert.equal(masterExportBlock("ADMIN", false, "{\"customers\":true}", "customers"), "This account is disabled");
});
