// Fix 639: General country (any country): setup rules, the GEN pack with the tax off and on, licence module countryGEN.
import test from "node:test";
import assert from "node:assert/strict";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";
import { PACK_META, availableCountries, noTaxCompany, setActiveRegime, setGeneralTax, taxNameOf } from "./tax/meta.ts";
import { computeDocumentTax } from "./tax/engine.ts";
import { packSeed } from "./tax/seed.ts";

const KE = { countryName: "Kenya", countryCode: "KE", taxIdLabel: "KRA PIN", taxName: "VAT" };

test("setup: country name needed; tax on needs a name, a label and a rate above 0; damaged JSON reads as no tax", () => {
  assert.equal(checkGeneralTax({ taxOn: false }).ok, false);
  assert.equal(checkGeneralTax({ ...KE, taxOn: false }).ok, true);
  assert.equal(checkGeneralTax({ ...KE, taxOn: true, defaultRatePct: 0 }).ok, false);
  assert.equal(checkGeneralTax({ ...KE, taxOn: true, defaultRatePct: 16.12345 }).ok, false);
  assert.equal(checkGeneralTax({ ...KE, countryCode: "KEN", taxOn: false }).ok, false);
  const ok = checkGeneralTax({ ...KE, taxOn: true, defaultRatePct: 16 });
  assert.ok(ok.ok && ok.value.defaultRatePct === 16 && ok.value.taxIdLabel === "KRA PIN");
  assert.deepEqual(parseGeneralTax("{bad").taxOn, false);
  assert.equal(parseGeneralTax({ taxOn: false, defaultRatePct: 16 }).defaultRatePct, 0, "no rate while the tax is off");
});

test("GEN pack: registered for the Country step, own seed without rates or places", () => {
  assert.ok(PACK_META.GEN);
  assert.ok(availableCountries().some((c) => c.code === "GEN"));
  const seed = packSeed("GEN");
  assert.ok(seed && seed.taxRates.length === 0 && seed.places.length === 0 && seed.defaultRatePct === 0);
  assert.equal(seed?.chart.find((r) => r.code === "6014")?.name, "Output tax");
  assert.ok(!seed?.chart.some((r) => /ADCB|Federal Tax/i.test(r.name)), "no UAE names");
});

test("GEN pack: tax off = no tax on any line; tax on = the company's rate", () => {
  setActiveRegime("GEN");
  try {
    setGeneralTax(parseGeneralTax({ ...KE, taxOn: false }));
    assert.equal(noTaxCompany(), true);
    const off = computeDocumentTax({ regime: "GEN", docType: "invoice", role: "sale", date: "2026-11-01", kind: "STANDARD", discount: 0, lines: [{ amount: 1000, ratePct: 16 }] });
    assert.equal(off.taxTotal, 0);
    assert.equal(off.total, 1000);
    assert.deepEqual(off.components, []);
    setGeneralTax(parseGeneralTax({ ...KE, taxOn: true, defaultRatePct: 16 }));
    assert.equal(noTaxCompany(), false);
    assert.equal(taxNameOf(), "VAT");
    assert.equal(PACK_META.GEN.taxIdLabel, "KRA PIN");
    const on = computeDocumentTax({ regime: "GEN", docType: "invoice", role: "sale", date: "2026-11-01", kind: "STANDARD", discount: 0, lines: [{ amount: 1000, ratePct: 16 }, { amount: 333.33, ratePct: 16 }] });
    assert.equal(on.taxTotal, 213.33);
    assert.equal(on.lines.reduce((s, l) => s + l.taxes[0].amount, 0).toFixed(2), "213.33");
  } finally {
    setGeneralTax(parseGeneralTax(""));
    setActiveRegime("AE");
  }
  assert.equal(noTaxCompany(), false, "UAE books are never a no-tax company");
  assert.equal(taxNameOf(), "VAT");
});
