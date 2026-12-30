import assert from "node:assert/strict";
import test from "node:test";
import { isModuleEnabled, setLicensedModules } from "./module-flags.ts";
import {
  SETTINGS_PERMISSIONS,
  defaultsForRole,
  hasPerm,
  stringifyPermissions,
  withTaxSettings,
  type ActionKey,
  type PermissionsMap,
} from "./permissions.ts";

// Fix 686: Settings: tax & e-invoicing is its own row; nobody loses what Settings / Company gave them.
const ACTIONS: ActionKey[] = ["view", "add", "edit", "delete"];
const ROLES = ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"];

test("Fix 686: a user saved before the split keeps exactly what Settings gave, for every role and every saved combination", () => {
  for (const role of ROLES) {
    for (const settings of [
      { view: false, add: false, edit: false, delete: false },
      { view: true, add: false, edit: false, delete: false },
      { view: true, add: true, edit: true, delete: false },
      { view: true, add: true, edit: true, delete: true },
    ]) {
      const raw = stringifyPermissions({ invoices: { view: true, add: true, edit: true, delete: false }, settings });
      for (const a of ACTIONS) {
        assert.equal(hasPerm(raw, "taxSettings", a, role), role === "ADMIN" ? true : hasPerm(raw, "settings", a, role), `${role} ${a}`);
      }
    }
  }
});

test("Fix 686: a user with no saved ticks at all follows the role defaults of Settings", () => {
  for (const role of ROLES) {
    for (const raw of [null, "", "{}"]) {
      for (const a of ACTIONS) {
        assert.equal(hasPerm(raw, "taxSettings", a, role), hasPerm(raw, "settings", a, role), `${role} ${a}`);
      }
    }
    const d = defaultsForRole(role);
    assert.deepEqual(d.taxSettings, d.settings, role);
  }
  assert.deepEqual(defaultsForRole("ACCOUNTANT").taxSettings, { view: true, add: false, edit: false, delete: false });
  assert.deepEqual(defaultsForRole("SALES").taxSettings, { view: false, add: false, edit: false, delete: false });
});

test("Fix 686: the administrator, the owner account and the Admin tools row", () => {
  for (const a of ACTIONS) {
    assert.equal(hasPerm(stringifyPermissions({ settings: { view: false, add: false, edit: false, delete: false }, taxSettings: { view: false, add: false, edit: false, delete: false } }), "taxSettings", a, "ADMIN"), true);
    assert.equal(hasPerm("{}", "taxSettings", a, "SUPERADMIN"), true);
    assert.equal(hasPerm("{}", "database", a, "ADMIN"), true, "Community Edition: Admin tools belong to the administrator");
    assert.equal(hasPerm("{}", "database", a, "ACCOUNTANT"), false);
  }
});

test("Fix 686: a saved tax row wins both ways, so Settings can be given without tax and tax without general edit", () => {
  const generalOnly: PermissionsMap = { settings: { view: true, add: true, edit: true, delete: false }, taxSettings: { view: true, add: false, edit: false, delete: false } };
  const raw1 = stringifyPermissions(generalOnly);
  assert.equal(hasPerm(raw1, "settings", "edit", "ACCOUNTANT"), true);
  assert.equal(hasPerm(raw1, "taxSettings", "view", "ACCOUNTANT"), true);
  assert.equal(hasPerm(raw1, "taxSettings", "edit", "ACCOUNTANT"), false);
  const none: PermissionsMap = { settings: { view: true, add: true, edit: true, delete: false }, taxSettings: { view: false, add: false, edit: false, delete: false } };
  assert.equal(hasPerm(stringifyPermissions(none), "taxSettings", "view", "ACCOUNTANT"), false);
  const taxOnly: PermissionsMap = { settings: { view: true, add: false, edit: false, delete: false }, taxSettings: { view: true, add: true, edit: true, delete: false } };
  assert.equal(hasPerm(stringifyPermissions(taxOnly), "taxSettings", "edit", "ACCOUNTANT"), true);
  assert.equal(hasPerm(stringifyPermissions(taxOnly), "settings", "edit", "ACCOUNTANT"), false);
});

test("Fix 686: the Users screen shows an old user's tax row as Settings had it, so saving the form does not remove access", () => {
  const old: PermissionsMap = { settings: { view: true, add: true, edit: true, delete: false } };
  assert.deepEqual(withTaxSettings(old).taxSettings, old.settings);
  assert.notEqual(withTaxSettings(old).taxSettings, old.settings);
  const saved: PermissionsMap = { settings: old.settings, taxSettings: { view: true, add: false, edit: false, delete: false } };
  assert.equal(withTaxSettings(saved), saved);
  assert.deepEqual(SETTINGS_PERMISSIONS.map((m) => m.key), ["taxSettings"]);
});

test("Fix 686: a licence list never switches the tax settings row off (it is part of Settings, not a licensed module)", () => {
  try {
    setLicensedModules(["invoices", "customers"]);
    assert.equal(isModuleEnabled("{}", "taxSettings"), true);
    assert.equal(isModuleEnabled("{}", "settings"), true);
  } finally {
    setLicensedModules(null);
  }
});
