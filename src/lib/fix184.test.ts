import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { moduleInLicence, setLicenceModuleOff, setLicenceModuleOn, setLicensedModules } from "./module-flags.ts";

test("the company-delete permission is on only when this licence's list ticks it", () => {
  for (const [list, expected] of [
    [null, false], // "all modules" / old installs / trials: never
    [["invoices", "licenceV2"], false], // a list that does not tick it
    [["invoices", "licenceV2", "companyDelete"], true],
  ] as const) {
    setLicenceModuleOff([]);
    setLicensedModules(list as string[] | null);
    assert.equal(moduleInLicence("companyDelete"), expected, JSON.stringify(list));
  }
  // an older list (no mark) does not grant it either, while it still grants the newer screens
  setLicensedModules(["invoices"]);
  assert.equal(moduleInLicence("companyDelete"), false);
  assert.equal(moduleInLicence("yearEnd"), true);
  // the owner's per-PC switch can still turn it off
  setLicensedModules(["companyDelete"]);
  setLicenceModuleOff(["companyDelete"]);
  assert.equal(moduleInLicence("companyDelete"), false);
  setLicenceModuleOff([]);
  setLicensedModules(null);
});

test("the delete route lets an administrator delete any company only with the licence permission", () => {
  const server = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
  assert.match(server, /const adminMayAny = adminCall && adminMayDeleteCompanies\(currentLicense\(\)\);/);
});

test("a remembered sign-in that is not accepted says why on the login page", async () => {
  const lib = readFileSync(new URL("./restore-signin.ts", import.meta.url), "utf8");
  for (const text of ["no saved sign-in for this company", "no longer holds it", "ended by the company switch", "did not answer", "could not be read"]) assert.ok(lib.includes(text), text);
  const login = readFileSync(new URL("../routes/login.tsx", import.meta.url), "utf8");
  assert.match(login, /else setRestoreWhy\(restoreNote\(\)\);/);
  assert.match(login, /restoreWhy \? `\$\{companyChanged\} \$\{restoreWhy\}` : companyChanged/);
});

test("the company-delete permission reaches the PC", () => {
  const books = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
  assert.match(books, /store\.setModuleOn\("companyDelete", want\)/);
  assert.match(books, /modules\.companyDelete = adminMayDeleteCompanies\(lic\)/);
  // the window and the main-PC action host read the grant the same way
  setLicenceModuleOn(["companyDelete"]);
  setLicensedModules(null);
  assert.equal(moduleInLicence("companyDelete"), true);
  setLicenceModuleOff(["companyDelete"]);
  assert.equal(moduleInLicence("companyDelete"), false);
  setLicenceModuleOff([]);
  setLicenceModuleOn([]);
  assert.equal(moduleInLicence("companyDelete"), false);
});
