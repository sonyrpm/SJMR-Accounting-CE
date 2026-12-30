// Fix 713: the customers and vendors screens and the purchase form re-use a list already loaded when the table fingerprint is unchanged.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { forgetLoadedLists, loadIfChanged } from "../src/lib/party-stamp.ts";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("Fix 713: a list is loaded again only when the fingerprint changes", async () => {
  forgetLoadedLists();
  let stamp = "1:a";
  let loads = 0;
  const load = async () => { loads += 1; return [{ id: "s1", n: loads }]; };
  const first = await loadIfChanged("t", async () => stamp, load);
  const again = await loadIfChanged("t", async () => stamp, load);
  assert.equal(loads, 1);
  assert.equal(again, first);
  stamp = "1:b";
  const changed = await loadIfChanged("t", async () => stamp, load);
  assert.equal(loads, 2);
  assert.deepEqual(changed, [{ id: "s1", n: 2 }]);
  // no fingerprint (older main PC): always load, as before
  await loadIfChanged("t", async () => { throw new Error("Unknown books action"); }, load);
  await loadIfChanged("t", async () => "", load);
  assert.equal(loads, 4);
});

test("Fix 713: screens and purchase form use the fingerprint; suppliersStamp is a books action", () => {
  assert.match(read("src/routes/_authed/customers.tsx"), /loadIfChanged\("customers", \(\) => customersStamp\(\), \(\) => listCustomers\(\{ data: \{ q: "" \} \}\)\)/);
  assert.match(read("src/routes/_authed/vendors.tsx"), /loadIfChanged\("vendors", \(\) => suppliersStamp\(\), \(\) => listSuppliers\(\{ data: \{ q: "" \} \}\)\)/);
  const pf = read("src/components/purchase-form.tsx");
  assert.equal((pf.match(/loadIfChanged\("purchase-form-suppliers"/g) || []).length, 2);
  assert.doesNotMatch(pf, /void listSuppliers\(\{ data: \{ q: "" \} \}\)\.then\(setSuppliers\)/);
  const m = read("src/lib/server/masters.ts");
  assert.match(m, /name: "masters\.suppliersStamp"[\s\S]{0,400}requireModule\(sql, context\.userId, "vendors", "view"\)[\s\S]{0,300}from suppliers s/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"masters\.suppliersStamp"/);
});
