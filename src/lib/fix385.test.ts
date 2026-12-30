import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canManageAdminJournals } from "./locked-edit.ts";
import { moduleInLicence, setLicensedModules, LICENCE_MODULES_MARK_V6 } from "./module-flags.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Fix 385: an Administrator needs the licence right as well as the company switch", () => {
  assert.equal(canManageAdminJournals("ADMIN", { admin_journal_edit_enabled: true }, true), true);
  assert.equal(canManageAdminJournals("ADMIN", { admin_journal_edit_enabled: true }, false), false);
  assert.equal(canManageAdminJournals("ADMIN", { admin_journal_edit_enabled: false }, true), false);
  assert.equal(canManageAdminJournals("ADMIN", null, true), true); // default on
  assert.equal(canManageAdminJournals("SUPERADMIN", { admin_journal_edit_enabled: false }, false), true); // the Developer is never limited
  assert.equal(canManageAdminJournals("ACCOUNTANT", null, true), false);
});

test("Fix 385: licence module adminJournalEdit is on for an older list, follows the tick on a new list", () => {
  setLicensedModules(["invoices", "licenceV2", "licenceV3", "licenceV4", "licenceV5"]); // saved before this fix: no V6 mark
  assert.equal(moduleInLicence("adminJournalEdit"), true);
  setLicensedModules(["invoices", "licenceV2", "licenceV3", "licenceV4", "licenceV5", LICENCE_MODULES_MARK_V6]);
  assert.equal(moduleInLicence("adminJournalEdit"), false);
  setLicensedModules(["invoices", "adminJournalEdit", "licenceV2", "licenceV3", "licenceV4", "licenceV5", LICENCE_MODULES_MARK_V6]);
  assert.equal(moduleInLicence("adminJournalEdit"), true);
  setLicensedModules(null);
});

test("Fix 385: the switch save makes no table change when the column exists", () => {
  const server = read("src/lib/server/locked-edit.ts");
  assert.match(server, /information_schema\.columns/);
  assert.match(server, /if \(!Number\(have\[0\]\?\.n \|\| 0\)\) await sql\.query/);
  assert.match(read("desktop/books-server.mjs"), /\["modAdminJournalEdit", "adminJournalEdit"\]/);
});

test("Fix 385: the dashboard alert poll keeps no retry-safety row, and old poll rows are pruned", () => {
  const host = read("desktop/server-fns-host.mjs");
  assert.match(host, /!NO_REQUEST_ROW\.has\(name\)/);
  assert.match(host, /kind in \('dashboard-tasks\.pollDashboardAlerts'/);
  const rows = read("desktop/save-requests.mjs");
  assert.match(rows, /NO_REQUEST_ROW = new Set\(\["dashboard-tasks\.pollDashboardAlerts"/);
});
