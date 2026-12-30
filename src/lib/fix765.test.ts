// Fix 765: Users & access. The rules (access levels, roles, special powers) and the wiring of the new screens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ACCESS_GROUPS,
  POWERS,
  ROLES,
  diffFromRole,
  filterPeople,
  fineTuneModules,
  groupState,
  initials,
  levelOf,
  levelPerm,
  peopleCounts,
  powerOn,
  roleLabel,
  roleStart,
  setGroupLevel,
  setPower,
  summarize,
  type StaffRow,
} from "@/lib/access-levels";
import { INVENTORY_PERMISSIONS, MODULES, SETTINGS_PERMISSIONS, defaultsForRole } from "@/lib/permissions";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("every screen permission sits in exactly one area", () => {
  const seen = new Map<string, number>();
  for (const g of ACCESS_GROUPS) for (const key of g.modules) seen.set(key, (seen.get(key) || 0) + 1);
  const wanted = [...MODULES.map((m) => m.key).filter((k) => k !== "database" && k !== "whatsapp"), ...INVENTORY_PERMISSIONS.map((m) => m.key), ...SETTINGS_PERMISSIONS.map((m) => m.key)];
  for (const key of wanted) assert.equal(seen.get(key), 1, `${key} must be in one area`);
  assert.equal(seen.size, wanted.length, "no area lists a permission that does not exist");
  assert.equal(fineTuneModules().length, wanted.length);
});

test("levels round-trip and odd ticks are named custom", () => {
  for (const lv of ["none", "view", "work", "full"] as const) assert.equal(levelOf(levelPerm(lv)), lv);
  assert.equal(levelOf({ view: true, add: false, edit: true, delete: false }), "custom");
  assert.equal(levelOf({ view: false, add: true, edit: false, delete: false }), "custom");
  assert.equal(levelOf(undefined), "none");
});

test("roles start exactly as the program's own defaults say", () => {
  const admin = roleStart("ADMIN");
  for (const { state } of admin.groups) assert.equal(state.level, "full");
  assert.ok(admin.powers.every((p) => p.on), "the Administrator has every special power");

  const sales = roleStart("SALES");
  const byId = (r: ReturnType<typeof roleStart>, id: string) => r.groups.find((g) => g.group.id === id)!.state;
  assert.equal(byId(sales, "sales").level, "work");
  assert.equal(byId(sales, "payroll").level, "none");
  assert.equal(byId(sales, "users").level, "none");
  assert.equal(byId(sales, "purchases").level, "view");
  assert.ok(sales.powers.filter((p) => p.on).map((p) => p.power.key).join() === "partyLists", "Sales starts with the smart lists only");

  const viewer = roleStart("VIEWER");
  assert.equal(byId(viewer, "sales").level, "view");
  assert.equal(byId(viewer, "users").level, "none");

  const acct = roleStart("ACCOUNTANT");
  assert.equal(byId(acct, "accounting").level, "full");
  // Settings is view only for a new Accountant: the area shows that as an exception, it is never hidden
  const setup = byId(acct, "setup");
  assert.ok(setup.exceptions.some((e) => e.key === "settings" && e.level === "view"));
  assert.deepEqual(acct.powers.filter((p) => p.on).map((p) => p.power.key).sort(), ["bankRecon", "bulkEdit", "einvoiceSend", "partyLists", "pettyCash"].sort());
});

test("changing an area or a power is counted against the role", () => {
  const base = defaultsForRole("ACCOUNTANT");
  assert.equal(diffFromRole(base, "ACCOUNTANT").count, 0);
  const staff = setGroupLevel(base, ACCESS_GROUPS.find((g) => g.id === "payroll")!, "work");
  const d1 = diffFromRole(staff, "ACCOUNTANT");
  assert.deepEqual(d1.areas, ["Staff and payroll"]);
  assert.equal(d1.count, 1);
  const withDelete = setPower(staff, "hiSec", true);
  const d2 = diffFromRole(withDelete, "ACCOUNTANT");
  assert.deepEqual(d2.powers, ["Delete records"]);
  assert.equal(d2.count, 2);
  // back to the role = no change
  const reset = setPower(setGroupLevel(withDelete, ACCESS_GROUPS.find((g) => g.id === "payroll")!, "full"), "hiSec", false);
  assert.equal(diffFromRole(reset, "ACCOUNTANT").count, 0);
});

test("special powers read and write the saved shapes the program already checks", () => {
  let m = defaultsForRole("SALES");
  assert.equal(powerOn(m, "SALES", "hiSec"), false);
  m = setPower(m, "hiSec", true);
  assert.deepEqual(m.hiSec, { view: true, add: false, edit: false, delete: true });
  assert.equal(powerOn(m, "SALES", "hiSec"), true);
  m = setPower(m, "clientVpn", true);
  assert.equal(m.clientVpn?.edit, true);
  assert.equal(m.clientVpn?.view, true);
  assert.equal(powerOn(m, "SALES", "clientVpn"), true);
  m = setPower(m, "partyLists", false);
  assert.equal(powerOn(m, "SALES", "partyLists"), false);
  // a user saved before a tick existed gets the role's default
  assert.equal(powerOn({}, "ACCOUNTANT", "einvoiceSend"), true);
  assert.equal(powerOn({}, "SALES", "einvoiceSend"), false);
  // every power key is one the program really checks
  assert.equal(POWERS.length, 12);
  // Community Edition: no switch for a feature this edition does not have
  assert.equal(POWERS.some((p) => /whatsapp|vpn/i.test(`${p.label} ${p.hint}`)), false);
  assert.equal(powerOn({}, "ACCOUNTANT", "pettyApprove"), false);
  assert.equal(powerOn(setPower({}, "pettyApprove", true), "ACCOUNTANT", "pettyApprove"), true);
});

test("the plain summary lists can and cannot", () => {
  const s = summarize(defaultsForRole("SALES"), "SALES");
  assert.ok(s.can.some((l) => l.startsWith("Add and change, but not delete, in:") && l.includes("sales and customers")));
  assert.ok(s.cannot.some((l) => l.startsWith("Open:") && l.includes("staff and payroll")));
  assert.ok(s.cannot.includes("Delete records"));
  const admin = summarize(defaultsForRole("ADMIN"), "ADMIN");
  assert.equal(admin.cannot.length, 0);
  assert.ok(admin.can.some((l) => l.includes("Delete records") && l.includes("asks the PIN")));
});

test("people list: names, filters, counts", () => {
  const rows: StaffRow[] = [
    { id: "1", name: "Fatima Khan", username: "fatima", email: null, role: "ADMIN", permissions: "{}", is_active: true },
    { id: "2", name: "Ravi Menon", username: "ravi", email: null, role: "ACCOUNTANT", permissions: "{}", is_active: true },
    { id: "3", name: "Hassan Karim", username: "hassan", email: "h@x.test", role: "VIEWER", permissions: "{}", is_active: false },
  ];
  assert.equal(initials("Fatima Khan"), "FK");
  assert.equal(initials("ravi"), "R");
  assert.equal(initials(""), "?");
  assert.deepEqual(peopleCounts(rows), { all: 3, ADMIN: 1, ACCOUNTANT: 1, SALES: 0, VIEWER: 1, off: 1 });
  assert.deepEqual(filterPeople(rows, "off", "").map((r) => r.id), ["3"]);
  assert.deepEqual(filterPeople(rows, "ACCOUNTANT", "").map((r) => r.id), ["2"]);
  assert.deepEqual(filterPeople(rows, "all", "karim").map((r) => r.id), ["3"]);
  assert.deepEqual(filterPeople(rows, "all", "h@x").map((r) => r.id), ["3"]);
  assert.equal(roleLabel("ADMIN"), "Administrator");
  assert.equal(roleLabel("SUPERADMIN"), "Main PC");
  assert.equal(ROLES.length, 4);
  // an area with a single odd screen keeps the majority level and names the exception
  const odd = { ...defaultsForRole("ADMIN"), invoices: { view: true, add: false, edit: false, delete: false } };
  const st = groupState(odd, ACCESS_GROUPS[0]);
  assert.equal(st.level, "full");
  assert.deepEqual(st.exceptions.map((e) => e.key), ["invoices"]);
});

test("wiring: the Users page has four tabs and old places point to it", () => {
  const page = read("src/routes/_authed/users.tsx");
  for (const id of ["people", "roles", "signin", "switches"]) assert.ok(page.includes(`"${id}"`), `tab ${id}`);
  assert.ok(page.includes("validateSearch"), "the tab is a search parameter, so other screens can link to it");
  const shell = read("src/components/app-shell.tsx");
  assert.ok(shell.includes('name: "Users & access"'), "the menu says Users & access");
  const settings = read("src/routes/_authed/settings.tsx");
  assert.ok(settings.includes("tab: \"switches\""), "Settings points to the company switches");
});
