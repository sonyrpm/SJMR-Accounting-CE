// Fix 640: setup rules of a General company's tax in parts, reverse charge and input tax; what the document screens offer.
import assert from "node:assert/strict";
import test from "node:test";
import { checkGeneralTax, parseGeneralTax, GEN_PART_ACCOUNTS } from "./tax/packs/gen/profile.ts";
import { setActiveRegime, setGeneralTax } from "./tax/meta.ts";
import { taxAccountCodes } from "./tax/accounts.ts";
import { genInclStart, genInputChoice, reverseChargeOffered } from "./gen-doc-rules.ts";

const BASE = { countryName: "Kenya", countryCode: "KE", taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 16 };

test("parts: 2 or 3 named parts adding up to 100%, anything else refused; a damaged saved list reads as one tax", () => {
  const ok = checkGeneralTax({ ...BASE, parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value.parts, [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }]);
  for (const parts of [[{ name: "A", sharePct: 100 }], [{ name: "A", sharePct: 50 }, { name: "B", sharePct: 49 }], [{ name: "A", sharePct: 50 }, { name: "a", sharePct: 50 }], [{ name: "A", sharePct: 25 }, { name: "B", sharePct: 25 }, { name: "C", sharePct: 25 }, { name: "D", sharePct: 25 }], [{ name: "A", sharePct: 50.001 }, { name: "B", sharePct: 49.999 }]]) {
    assert.equal(checkGeneralTax({ ...BASE, parts }).ok, false, JSON.stringify(parts));
  }
  assert.deepEqual(parseGeneralTax({ ...BASE, parts: [{ name: "A", sharePct: 70 }, { name: "B", sharePct: 20 }] }).parts, []);
  assert.deepEqual(parseGeneralTax({ ...BASE, taxOn: false, parts: [{ name: "A", sharePct: 50 }, { name: "B", sharePct: 50 }] }).parts, [], "no tax = no parts");
  assert.equal(parseGeneralTax({ ...BASE, inputRecovery: "maybe" }).inputRecovery, "yes");
  assert.equal(checkGeneralTax({ ...BASE, inputRecovery: "maybe" }).ok, false);
  assert.equal(parseGeneralTax({ ...BASE, taxOn: false, reverseCharge: true }).reverseCharge, false);
});

test("screens and accounts follow the open company: UAE unchanged, General by its setup", () => {
  try {
    setActiveRegime("AE");
    assert.equal(reverseChargeOffered(), true);
    assert.equal(genInputChoice(), false);
    assert.deepEqual(genInclStart(), {});
    assert.deepEqual(taxAccountCodes(), ["6014", "2010"]);
    setActiveRegime("GEN");
    setGeneralTax(parseGeneralTax({ ...BASE }));
    assert.equal(reverseChargeOffered(), false);
    assert.deepEqual(taxAccountCodes("GEN"), ["6014", "2010"]);
    setGeneralTax(parseGeneralTax({ ...BASE, reverseCharge: true, inputRecovery: "bill", pricesIncl: true, parts: [{ name: "A", sharePct: 50 }, { name: "B", sharePct: 30 }, { name: "C", sharePct: 20 }] }));
    assert.equal(reverseChargeOffered(), true);
    assert.equal(genInputChoice(), true);
    assert.deepEqual(genInclStart(), { inclTick: true });
    assert.deepEqual(taxAccountCodes("GEN"), ["6014", "2010", "6016", "2011", "6017", "2012"]);
    assert.equal(GEN_PART_ACCOUNTS.length, 3);
  } finally {
    setGeneralTax(parseGeneralTax({}));
    setActiveRegime("");
  }
});

test("the country of a General company comes from the world list; the UAE and India are left out", async () => {
  const { WORLD_COUNTRIES, generalCountries, countryNameOf } = await import("./world-countries.ts");
  assert.equal(WORLD_COUNTRIES.length, 249);
  assert.equal(generalCountries().length, 248, "247 countries + None (Fix 643)");
  assert.equal(generalCountries().some(([c]) => c === "AE" || c === "IN"), false);
  assert.equal(countryNameOf("ke"), "Kenya");
  for (const countryCode of ["AE", "IN"]) assert.match(String((checkGeneralTax({ ...BASE, countryCode }) as { error?: string }).error), /own country choice/);
  assert.equal(checkGeneralTax({ ...BASE, countryCode: "" }).ok, false);
  assert.equal(checkGeneralTax({ ...BASE, countryCode: "QQ" }).ok, false);
  const typed = checkGeneralTax({ ...BASE, countryCode: "ke", countryName: "Something else" });
  assert.ok(typed.ok && typed.value.countryName === "Kenya" && typed.value.countryCode === "KE", "the name always comes from the list");
});
