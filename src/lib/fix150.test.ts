import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moduleInLicence, setLicenceModuleOff, setLicensedModules } from "./module-flags.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("M1/M2: the books server's module rule equals the app's rule on many licences", async () => {
  const { moduleAllowed, countryAllowed }: any = await import(String("../../desktop/licence-modules.mjs"));
  const lists: Array<string[] | null> = [null, [], ["invoices"], ["invoices", "countryIN"], ["licenceV2", "invoices"], ["licenceV2", "invoices", "countryAE"], ["licenceV2", "countryAE", "countryIN", "yearEnd"]];
  const offs: string[][] = [[], ["invoices"], ["countryIN"], ["yearEnd", "gstReturns"]];
  const keys = ["settings", "users", "backup", "database", "invoices", "receipts", "yearEnd", "gstReturns", "companies", "cloudBackup", "countryAE", "countryIN", "logs"];
  let cases = 0;
  try {
    for (const list of lists) for (const off of offs) {
      setLicensedModules(list);
      setLicenceModuleOff(off);
      for (const key of keys) {
        assert.equal(moduleAllowed({ modules: list, moduleOff: off }, key), moduleInLicence(key), `${key} list=${JSON.stringify(list)} off=${JSON.stringify(off)}`);
        cases += 1;
      }
    }
  } finally {
    setLicensedModules(null);
    setLicenceModuleOff([]);
  }
  assert.ok(cases > 300);
  // a licence that names only India refuses a UAE company; an older licence (no mark) allows both; the owner's switch wins
  assert.equal(countryAllowed({ modules: ["licenceV2", "countryIN"], moduleOff: [] }, "AE"), false);
  assert.equal(countryAllowed({ modules: ["licenceV2", "countryIN"], moduleOff: [] }, "IN"), true);
  assert.equal(countryAllowed({ modules: ["invoices"], moduleOff: [] }, "AE"), true);
  assert.equal(countryAllowed({ modules: null, moduleOff: ["countryIN"] }, "IN"), false);
});

test("M1/M2: the main PC passes the owner's module switches to every action, and every way to start a company checks the licence", () => {
  const host = read("desktop/server-fns-host.mjs");
  assert.equal((host.match(/mod\.setLicenceModuleOff\(deps\.currentLicense\(\)\.moduleOff \?\? \[\]\)/g) || []).length, 2, "ready step and each action");
  assert.match(read("src/server-fns/entry.ts"), /setLicenceModuleOff/);
  assert.match(read("scripts/build-server-fns.mjs"), /setLicensedModules, setLicenceModuleOff/, "the built bundle must export it, or the main PC silently ignores the owner's switches");
  const books = read("desktop/books-server.mjs");
  assert.equal((books.match(/assertCountryLicensed\(/g) || []).length, 4, "definition + create, first company, restore as first company");
  assert.match(read("desktop/licence-modules.mjs"), /licence allows/);
  assert.match(read("scripts/pack-windows.mjs"), /licence-modules\.mjs/);
});
