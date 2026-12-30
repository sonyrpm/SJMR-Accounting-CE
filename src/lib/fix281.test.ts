// Fix 281: one-tick user permissions for the newer functions: send / mark e-invoices, unlock a sent e-invoice, bulk edit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TICK_PERMISSIONS, defaultsForRole, hasPerm, isTickPermission, stringifyPermissions, MODULES } from "./permissions.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const saved = (o: Record<string, { view: boolean }>) => stringifyPermissions(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { view: v.view, add: false, edit: false, delete: false }])) as never);

test("defaults: the Administrator always; unlock nobody else; send and bulk edit the Accountant; a saved tick wins both ways", () => {
  for (const key of ["einvoiceSend", "einvoiceUnlock", "bulkEdit"] as const) {
    assert.equal(isTickPermission(key), true);
    assert.equal(hasPerm("{}", key, "view", "ADMIN"), true, key);
    assert.equal(hasPerm("{}", key, "view", "SUPERADMIN"), true, key);
    assert.equal(hasPerm("{}", key, "view", "VIEWER"), false, key);
    assert.equal(hasPerm("{}", key, "view", "SALES"), false, key);
    assert.equal(hasPerm(saved({ [key]: { view: true } }), key, "view", "SALES"), true, "ticked for a sales user");
    assert.equal(hasPerm(saved({ [key]: { view: false } }), key, "view", "ACCOUNTANT"), false, "unticked for an accountant");
  }
  assert.equal(hasPerm("{}", "einvoiceSend", "view", "ACCOUNTANT"), true);
  assert.equal(hasPerm("{}", "bulkEdit", "view", "ACCOUNTANT"), true);
  assert.equal(hasPerm("{}", "einvoiceUnlock", "view", "ACCOUNTANT"), false, "unlock is never on by default");
  // an old saved user (module ticks only, no tick keys) keeps the default of the role
  const old = stringifyPermissions({ invoices: { view: true, add: true, edit: true, delete: false } });
  assert.equal(hasPerm(old, "einvoiceSend", "view", "ACCOUNTANT"), true);
  assert.equal(hasPerm(old, "einvoiceUnlock", "view", "ACCOUNTANT"), false);
  assert.equal(defaultsForRole("ACCOUNTANT").einvoiceUnlock?.view, false);
  assert.equal(defaultsForRole("ADMIN").einvoiceUnlock?.view, true);
  // ticks are not screens: the module matrix and the licence module list do not get them
  for (const t of TICK_PERMISSIONS) assert.equal(MODULES.some((m) => m.key === t.key), false);
});

test("wiring: the server refuses without the tick, the buttons follow it, the Users screen shows the ticks", () => {
  const actions = read("src/lib/server/ae-einvoice.ts");
  assert.equal((actions.match(/requireTick\((staff|checker), "einvoiceSend"/g) || []).length, 5, "mark as sent, check, send, recover a Wafeq submission, and (Fix 628) lock on a status read");
  assert.equal((actions.match(/requireTick\(staff, "einvoiceUnlock"/g) || []).length, 1);
  const bulk = read("src/lib/server/bulk-edit.ts");
  assert.equal((bulk.match(/requireTick\((staff|viewer), "bulkEdit"/g) || []).length, 4, "preview, apply, undo and (Fix 282) the history");
  const button = read("src/components/einvoice-button.tsx");
  assert.match(button, /\{!state && step === "" && maySend \? \(/);
  assert.match(button, /\{state && step === "" && mayUnlock \? \(/);
  assert.match(read("src/components/einvoice-provider-box.tsx"), /\{maySend \? \(/);
  assert.match(read("src/routes/_authed/inventory.tsx"), /can\("inventory", "edit"\) && can\("bulkEdit", "view"\)/);
  // Fix 765: the ticks are the special powers of the people editor
  assert.match(read("src/components/users-access/person-panel.tsx"), /POWERS\.map\(\(p\) => \(/);
  assert.match(read("src/lib/staff.ts"), /export function requireTick/);
});
