import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COMPANY_COUNTRIES, DEFAULT_COMPANY_COUNTRY, assertBackupCountry as serverAssert, backupCountryOf as serverCountryOf, companyCountry } from "./books-server.mjs";
import { COUNTRY_ONCE_SQL } from "./sql-guard.mjs";
import { availableCountries, countryChoice, registeredCountries } from "../src/lib/tax/meta.ts";
import { assertBackupCountry as appAssert, backupCountryOf as appCountryOf } from "../src/lib/tax/backup-country.ts";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("the books server offers exactly the countries the bundled tax packs offer", () => {
  assert.deepEqual(
    COMPANY_COUNTRIES.map((c) => [c.code, c.regime, c.currency, c.currencyDecimals]),
    registeredCountries().map((c) => [c.code, c.regime, c.currency, c.currencyDecimals]),
  );
  // India is released (Fix 106): everyone sees both countries. A pack registered as a preview would show to the Developer only.
  assert.deepEqual(availableCountries().map((c) => c.code), ["AE", "IN", "GEN"]);
  assert.deepEqual(availableCountries({ preview: true }).map((c) => c.code), ["AE", "IN", "GEN"]);
  assert.equal(DEFAULT_COMPANY_COUNTRY, countryChoice("")?.code);
  assert.equal(companyCountry("ae")?.code, "AE");
  assert.equal(companyCountry("ZZ"), null);
});

test("the staff SQL guard and the program write the same single statement, and every entry point uses the lock", () => {
  const stmt = /"(update settings set country_code = \$1[^"]*)"/.exec(read("src/lib/tax/profile.ts"))?.[1];
  assert.equal(stmt, COUNTRY_ONCE_SQL);
  assert.ok(read("src/lib/server/masters.ts").includes("assertCountryUnchanged(current[0], data)"));
  assert.ok(read("src/lib/companies.ts").includes("await writeCountryOnce(sql, chosen ? { ...country, currency: chosen.code, currencyDecimals: chosen.decimals } : country)"));
  assert.ok(read("src/lib/ensure-seed.ts").includes("await writeDefaultCountryOnce(sql)"));
  assert.ok(read("src/routes/_authed/companies.tsx").includes("availableCountries({ preview"));
  assert.ok(read("desktop/books-server.mjs").includes("country: body.country"));
});

test("the books server and the app read a backup's country the same way", () => {
  const samples = [
    {},
    { tables: {} },
    { country_code: "ae", tax_regime: "AE" },
    { country_code: "ZZ" },
    { tax_regime: "zz" },
    { country_code: "AE", tax_regime: "ZZ" },
    { tables: { settings: [{ id: "x", country_code: "QQ" }, { id: "company", country_code: "zz", tax_regime: "zz" }] } },
    { tables: { settings: [{ id: "company", company_name: "Old" }] } },
    { tables: { settings: [{ id: "company", country_code: " ", tax_regime: "" }] } },
    { country_code: "AE", tables: { settings: [{ id: "company", country_code: "ZZ" }] } },
  ];
  for (const sample of samples) {
    const app = appCountryOf(sample);
    assert.deepEqual(serverCountryOf(sample), { code: app.code, regime: app.regime }, JSON.stringify(sample));
    for (const open of [{ code: "AE", regime: "AE" }, { code: "ZZ", regime: "ZZ" }, { code: "", regime: "" }]) {
      const a = (() => { try { appAssert(sample, open); return "ok"; } catch (e) { return e.message; } })();
      const b = (() => { try { serverAssert(sample, open); return "ok"; } catch (e) { return e.message; } })();
      assert.equal(b, a, JSON.stringify([sample, open]));
    }
  }
});
