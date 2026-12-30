import test from "node:test";
import assert from "node:assert/strict";
import { assertCountryLicensed, rememberLicense } from "./books-server.mjs";

test("a company can only be made for a country the licence includes (Fix 150)", () => {
  try {
    rememberLicense({ state: "active", canPost: true, modules: ["licenceV2", "countryIN"], moduleOff: [] });
    assert.throws(() => assertCountryLicensed("AE"), /licence allows/i);
    assert.doesNotThrow(() => assertCountryLicensed("IN"));
    rememberLicense({ state: "active", canPost: true, modules: ["invoices"], moduleOff: [] });
    assert.doesNotThrow(() => assertCountryLicensed("AE"), "an older licence without the mark allows both");
    rememberLicense({ state: "active", canPost: true, modules: null, moduleOff: ["countryAE"] });
    assert.throws(() => assertCountryLicensed("AE"), /licence allows/i, "the owner's switch on this PC wins");
    assert.doesNotThrow(() => assertCountryLicensed("IN"));
  } finally {
    rememberLicense(null);
  }
});

import { adminMayDeleteCompanies, permissionAllowed } from "./licence-modules.mjs";

test("Fix 184: administrators may delete any company only when THIS licence ticks the permission", () => {
  assert.equal(adminMayDeleteCompanies({ modules: null }), false); // all modules / old install / trial: never
  assert.equal(adminMayDeleteCompanies({ modules: ["invoices", "licenceV2"] }), false);
  assert.equal(adminMayDeleteCompanies({ modules: ["invoices"] }), false); // an older list
  assert.equal(adminMayDeleteCompanies({ modules: ["invoices", "licenceV2", "companyDelete"] }), true);
  assert.equal(adminMayDeleteCompanies(null), false);
  assert.equal(permissionAllowed({ modules: ["companyDelete"], moduleOff: ["companyDelete"] }, "companyDelete"), false);
});

import { openLicense, readModuleOff, readModuleOn } from "./license-core.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
