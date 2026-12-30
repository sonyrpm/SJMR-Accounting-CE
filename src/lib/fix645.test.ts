// Fix 645: Arabic on General documents only when the company switches it on (default off).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { generalPrintSettings } from "./general-print.ts";
import { partialRecovery } from "./tax/itc-blocked.ts";

const base = { tax_regime: "GEN", general_tax: JSON.stringify({ taxOn: true, taxName: "VAT", countryCode: "ZZ", defaultRatePct: 16 }), invoice_lang: "both", invoice_print_opts: "{}" };

test("Fix 645: a General company prints English unless Arabic is switched on", () => {
  assert.equal(generalPrintSettings(base as Parameters<typeof generalPrintSettings>[0]).invoice_lang, "en", "an older shared language does not turn Arabic on");
  assert.equal(generalPrintSettings({ ...base, general_arabic: true } as Parameters<typeof generalPrintSettings>[0]).invoice_lang, "both");
  assert.equal(generalPrintSettings({ ...base, general_arabic: true, invoice_lang: "ar" } as Parameters<typeof generalPrintSettings>[0]).invoice_lang, "ar");
  const uae = { tax_regime: "AE", invoice_lang: "both" };
  assert.equal(generalPrintSettings(uae as Parameters<typeof generalPrintSettings>[0]).invoice_lang, "both", "UAE unchanged");
});

test("Fix 645: the switch is in Invoice Design and saved by Settings; the migration adds it off", () => {
  const design = fs.readFileSync(new URL("../routes/_authed/invoice-design.tsx", import.meta.url), "utf8");
  assert.match(design, /Enable Arabic on General documents/);
  assert.match(fs.readFileSync(new URL("./server/masters.ts", import.meta.url), "utf8"), /general_arabic = \$\$\{params\.length\}/);
  assert.match(fs.readFileSync(new URL("../../migrations/0133_general_arabic_recovery.sql", import.meta.url), "utf8"), /general_arabic boolean not null default false/);
});

test("Fix 645: the share not recovered is split over the lines in whole minor units", () => {
  const r = partialRecovery(0.16 * 3, 40, [{ amount: 1, vatAmount: 0.16 }, { amount: 1, vatAmount: 0.16 }, { amount: 1, vatAmount: 0.16 }]);
  assert.equal(r.recovered, 0.19);
  assert.equal(r.notRecovered, 0.29);
  assert.equal(Math.round(r.shares.reduce((a, b) => a + b, 0) * 100), 29);
});
