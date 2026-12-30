// Fix 644: General audit part 2: backup country of a General company, reprint of a taxed document, currencies, dedicated countries.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { generalPrintDoc, generalPrintSettings } from "./general-print.ts";
import { currencyInfo, knownCurrency } from "./currency.ts";
import { DEDICATED_PACK_COUNTRIES, generalCountries } from "./world-countries.ts";
import { PACK_META } from "./tax/meta.ts";
import { checkGeneralTax } from "./tax/packs/gen/profile.ts";

test("Fix 644: a document saved with tax reprints its tax after the tax was switched off", () => {
  const settings = { tax_regime: "GEN", general_tax: JSON.stringify({ taxOn: false, countryCode: "KE" }), invoice_title_en: "", invoice_print_opts: "{}" } as never;
  const taxed = { vatAmount: 160, customerTrn: "P051234567X" };
  const plain = { vatAmount: 0, customerTrn: "P051234567X" };
  const a = generalPrintSettings(settings, taxed) as unknown as Record<string, string>;
  assert.equal(JSON.parse(a.invoice_print_opts || "{}").colVat, undefined, "tax columns follow the design, not hidden");
  assert.notEqual(a.invoice_title_en, "INVOICE");
  assert.equal(generalPrintDoc(settings, taxed).customerTrn, "P051234567X");
  const b = generalPrintSettings(settings, plain) as unknown as Record<string, string>;
  assert.equal(JSON.parse(b.invoice_print_opts).colVat, false);
  assert.equal(b.invoice_title_en, "INVOICE");
  assert.equal(generalPrintDoc(settings, plain).customerTrn, "");
});

test("Fix 644: more currencies, with ISO decimals", () => {
  assert.equal(knownCurrency("ugx"), "UGX");
  assert.equal(currencyInfo("UGX").decimals, 0);
  assert.equal(currencyInfo("TZS").decimals, 2);
  assert.equal(currencyInfo("XOF").decimals, 0);
  assert.equal(currencyInfo("LYD").decimals, 3);
});

test("Fix 644: the countries kept out of General are exactly the countries with their own tax pack", () => {
  const packs = Object.keys(PACK_META).filter((k) => k !== "GEN").sort();
  assert.deepEqual([...DEDICATED_PACK_COUNTRIES].sort(), packs);
  for (const c of packs) {
    assert.ok(!generalCountries().some(([k]) => k === c), c);
    assert.equal(checkGeneralTax({ taxOn: false, countryCode: c }).ok, false, c);
  }
});

test("Fix 644: the General tax report stays in Reports with the tax off; parts come from the ledger", () => {
  const reports = fs.readFileSync(new URL("../routes/_authed/reports.tsx", import.meta.url), "utf8");
  assert.match(reports, /activeRegime\(\) === "GEN" \? "gen" :/);
  const server = fs.readFileSync(new URL("./server/general-tax.ts", import.meta.url), "utf8");
  assert.match(server, /GEN_PART_ACCOUNTS\.flatMap\(\(c\) => \[c\.output, c\.input\]\)/);
});
