// Fix 643: General country "None", more tax rates in the setup, no currency mark by default outside the UAE and India.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";
import { countryNameOf, generalCountries } from "./world-countries.ts";

test("Fix 643: 'None' is the first country and is accepted", () => {
  assert.deepEqual(generalCountries()[0], ["ZZ", "None"]);
  assert.equal(countryNameOf("ZZ"), "None");
  const r = checkGeneralTax({ taxOn: false, countryCode: "ZZ" });
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.value.countryName, "None");
});

test("Fix 643: more rates are checked and kept", () => {
  const base = { taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", defaultRatePct: 16 };
  const ok = checkGeneralTax({ ...base, rates: [{ name: "Reduced", pct: 8 }, { name: "", pct: 0 }, { name: "Special", pct: 2.5 }] });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(ok.ok && ok.value.rates, [{ name: "Reduced", pct: 8 }, { name: "", pct: 0 }, { name: "Special", pct: 2.5 }]);
  for (const bad of [[{ pct: 16 }], [{ pct: 8 }, { pct: 8 }], [{ pct: 101 }], [{ pct: "" }], Array.from({ length: 11 }, (_, i) => ({ pct: i + 1 }))]) {
    assert.equal(checkGeneralTax({ ...base, rates: bad }).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(parseGeneralTax({ ...base, taxOn: false, rates: [{ pct: 8 }] }).rates, [], "no rates while the tax is off");
});

test("Fix 643: a General company starts with no currency mark; the screens show None", () => {
  const companies = fs.readFileSync(new URL("./companies.ts", import.meta.url), "utf8");
  assert.match(companies, /regime === "GEN" && !String\(profile\.currencySymbol \|\| ""\)\.trim\(\) \? \{ \.\.\.profile, currencySymbol: "none" \}/);
  for (const f of ["../routes/_authed/companies.tsx", "../components/first-company-setup.tsx"]) {
    assert.match(fs.readFileSync(new URL(f, import.meta.url), "utf8"), /=== "GEN" \? "none" : ""/, f);
  }
});
