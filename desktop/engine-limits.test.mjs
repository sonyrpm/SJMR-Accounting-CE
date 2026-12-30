// Engine caps (Owner 2026-11-03): PGlite 6 users / 5 companies, PostgreSQL 50 users / 20 companies. One set of numbers in three copies.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ENGINE_CAPS, capsFor, companyRoomDecision, effectiveCompanyLimit } from "./engine-limits.mjs";
import { permissionAllowed, postgresAllowed } from "./licence-modules.mjs";
import { companyLimitDecision } from "./books-server.mjs";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("the agreed numbers, and the two copies are equal", () => {
  assert.deepEqual(ENGINE_CAPS, { pglite: { users: 6, companies: 5 }, native: { users: 50, companies: 20 } });
  const ts = read("../src/lib/engine-limits.ts");
  assert.match(ts, /pglite: \{ users: 6, companies: 5 \}/);
  assert.match(ts, /native: \{ users: 50, companies: 20 \}/);
});

test("the company limit is the lower of the licence number and the engine cap", () => {
  assert.equal(effectiveCompanyLimit("pglite", 0), 5);
  assert.equal(effectiveCompanyLimit("pglite", 3), 3);
  assert.equal(effectiveCompanyLimit("pglite", 50), 5, "a licence number above the cap is cut to the cap");
  assert.equal(effectiveCompanyLimit("native", 0), 20);
  assert.equal(effectiveCompanyLimit("native", 10), 10);
  assert.equal(effectiveCompanyLimit("native", 100), 20);
  assert.equal(capsFor("native").users, 50);
  assert.equal(capsFor("anything-else").users, 6);
});

test("creating a company: refused at the limit with the right text", () => {
  assert.equal(companyRoomDecision(4, 0, "pglite").ok, true);
  const five = companyRoomDecision(5, 0, "pglite");
  assert.equal(five.ok, false);
  assert.match(five.error, /Standard \(PGlite\) allows 5 companies\. PostgreSQL allows more \(Companies › Database engine\)\./);
  assert.equal(companyRoomDecision(19, 0, "native").ok, true);
  assert.match(companyRoomDecision(20, 0, "native").error, /^PostgreSQL allows 20 companies\.$/);
  assert.equal(companyRoomDecision(2, 2, "pglite").error, "SJMR Accounting Community allows 2 companies.", "the licence is stricter than the engine");
  // the books server keeps its old call shape (two arguments = Standard)
  assert.equal(companyLimitDecision(1, 1).error, "SJMR Accounting Community allows 1 companies.");
  assert.equal(companyLimitDecision(5, 0).ok, false);
  assert.equal(companyLimitDecision(5, 0, "native").ok, true);
});

test("the user cap is checked when a user is added and when an inactive user is switched on", async () => {
  const { ENGINE_CAPS: tsCaps, assertUserRoom, countActiveStaff, userLimitMessage } = await import("../src/lib/engine-limits.ts");
  assert.deepEqual(tsCaps, ENGINE_CAPS);
  assert.doesNotThrow(() => assertUserRoom(5, "pglite"));
  assert.throws(() => assertUserRoom(6, "pglite"), /Standard \(PGlite\) allows 6 users per company\. PostgreSQL allows more \(Companies › Database engine\)\./);
  assert.doesNotThrow(() => assertUserRoom(49, "native"));
  assert.throws(() => assertUserRoom(50, "native"), /PostgreSQL allows 50 users per company\./);
  assert.match(userLimitMessage("pglite"), /6 users/);
  const seen = [];
  const fake = { query: async (text, params) => { seen.push([text, params]); return [{ n: "3" }]; } };
  assert.equal(await countActiveStaff(fake, "x1"), 3);
  assert.match(seen[0][0], /is_active = true and upper\(coalesce\(role,''\)\) <> 'SUPERADMIN' and id <> \$1/, "only active staff, SuperAdmin not counted");
  assert.deepEqual(seen[0][1], ["x1"]);
  assert.match(read("../src/lib/server/books-admin.ts"), /if \(capped\) assertUserRoom\(await countActiveStaff\(sql\)\);\s+const id = nid\(\);/);
  assert.match(read("../src/lib/server/masters.ts"), /!asBool\(existing\[0\]\.is_active\)[^\n]*role !== "SUPERADMIN"[\s\S]*if \(capped\) assertUserRoom\(await countActiveStaff\(sql, data\.id\)\)/);
});

// The new staff caps blocked the Developer (SuperAdmin) as the ACTING person.
test("the user cap applies to the acting role: the Developer is exempt, an ordinary administrator is not; concurrent requests are counted again", async () => {
  const { userCapApplies, userCapExceeded, ENGINE_CAPS: caps } = await import("../src/lib/engine-limits.ts");
  assert.equal(userCapApplies("SUPERADMIN"), false);
  assert.equal(userCapApplies("superadmin"), false);
  for (const r of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER", "", undefined, null]) assert.equal(userCapApplies(r), true, String(r));
  const counting = (n) => ({ query: async () => [{ n: String(n) }] });
  assert.equal(await userCapExceeded(counting(caps.pglite.users), "pglite"), false, "at the cap is allowed");
  assert.equal(await userCapExceeded(counting(caps.pglite.users + 1), "pglite"), true, "one over: the later request takes its change back");
  assert.equal(await userCapExceeded(counting(caps.native.users + 1), "native"), true);
  const admin = read("../src/lib/server/books-admin.ts");
  assert.match(admin, /const capped = userCapApplies\(actor\.role\);/, "create checks the ACTING role");
  assert.match(admin, /if \(capped && \(await userCapExceeded\(sql\)\)\) \{\s+await sql\.query\("delete from staff_users where id = \$1"/);
  const masters = read("../src/lib/server/masters.ts");
  assert.match(masters, /userCapApplies\(me\.role\)/, "reactivation checks the ACTING role");
  assert.match(masters, /if \(capped && \(await userCapExceeded\(sql\)\)\) \{\s+await sql\.query\("update staff_users set is_active = false/);
  assert.doesNotMatch(admin + masters, /role === "SUPERADMIN"[^\n]*assertUserRoom|bypassCap|skipCap/, "no general bypass");
});

test("the books server tells the actions which engine is open and reports the effective company limit", () => {
  const src = read("./books-server.mjs");
  assert.match(src, /globalThis\.__sjmrEngine = \(\) => openEngine;/);
  assert.match(src, /limit: effectiveCompanyLimit\(enginePlanForLimits\(\), currentLicense\(\)\.maxCompanies\)/);
  assert.equal((src.match(/companyLimitDecision\([^\n]*enginePlanForLimits\(\)\)/g) || []).length, 2);
});

test("Fix 761: PostgreSQL is the default of every licence; only a marked list that leaves it out, or a PC switched off, is Standard only", () => {
  assert.equal(postgresAllowed({ modules: null }), true);
  assert.equal(postgresAllowed({ modules: ["invoices"] }), true, "a list saved before the V8 mark");
  assert.equal(postgresAllowed({ modules: ["invoices", "licenceV8"] }), false, "marked and not ticked = Standard (PGlite) only");
  assert.equal(postgresAllowed({ modules: ["invoices", "licenceV8", "postgresEngine"] }), true);
  assert.equal(postgresAllowed({ modules: ["postgresEngine", "licenceV8"], moduleOff: ["postgresEngine"] }), false, "switched off on this PC");
  assert.equal(postgresAllowed({ modules: ["invoices", "licenceV8"], moduleOn: ["postgresEngine"] }), true, "switched on from the feature table");
  assert.equal(permissionAllowed({ modules: ["x"], moduleOn: ["postgresEngine"] }, "postgresEngine"), true);
  assert.match(read("../src/lib/module-flags.ts"), /PERMISSION_MODULES: string\[\] = \["companyDelete", "pgMove"\]/);
});

test("Community Edition: the fixed licence lets customers move companies to PostgreSQL", async () => {
  const { pgMoveAllowed } = await import("./licence-modules.mjs");
  const { freeLicenseState } = await import("./license-core.mjs");
  assert.equal(pgMoveAllowed(freeLicenseState()), true);
});
