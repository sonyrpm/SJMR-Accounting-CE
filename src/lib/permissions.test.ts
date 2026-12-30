import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MODULES, assertStaffRole, defaultsForRole, hasPerm } from "./permissions.ts";
import { auditRowHiddenFrom } from "./audit-visibility.ts";
import { createLocalStaff } from "./local-auth.ts";
import { skipHiSecPin } from "./hi-sec-pin.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("a staff user cannot be saved as SuperAdmin", async () => {
  assert.equal(assertStaffRole("sales"), "SALES");
  assert.throws(() => assertStaffRole("SUPERADMIN"), /Invalid role/);
  assert.throws(() => assertStaffRole(""), /Invalid role/);
  await assert.rejects(
    () => createLocalStaff({ name: "A", username: "not-super", password: "secret1", role: "SUPERADMIN" }),
    /Invalid role/,
  );
  const masters = readFileSync(join(root, "src/lib/server/masters.ts"), "utf8");
  const update = masters.slice(masters.indexOf("export const updateStaff"), masters.indexOf("export const listAudit"));
  assert.match(update, /assertStaffRole\(data\.role \|\| String\(existing\[0\]\.role/);
});

test("salary statement allows SuperAdmin and the books SQL uses the SuperAdmin session", () => {
  const payroll = readFileSync(join(root, "src/lib/server/payroll.ts"), "utf8");
  const start = payroll.indexOf("export const employeeSalaryStatement");
  const statement = payroll.slice(start, payroll.indexOf("const runs = await sql.query", start));
  assert.match(statement, /staff\.role !== "ADMIN" && staff\.role !== "SUPERADMIN"/);
  assert.match(statement, /requireHiSec\(sql, context\.userId, String\(data\.hiSecPin \|\| ""\)\)/);
  const pinCheck = statement.indexOf("requireHiSec");
  assert.ok(pinCheck > 0);
  assert.ok(pinCheck < statement.indexOf("ensurePayrollSchema"));
  assert.equal(skipHiSecPin("SUPERADMIN"), true);
  assert.equal(skipHiSecPin("ADMIN"), false);
  const employees = readFileSync(join(root, "src/routes/_authed/employees/index.tsx"), "utf8");
  const report = employees.slice(employees.indexOf('key: "rep"'), employees.indexOf('key: "del"'));
  assert.match(report, /staff\?\.role !== "SUPERADMIN"/);
  assert.match(report, /hiSecPin: pin/);
  assert.match(employees, /staff\?\.role === "ADMIN" \|\| staff\?\.role === "SUPERADMIN"/);
  assert.match(employees, /askHiSecPin/);
  assert.equal(employees.includes("window.prompt"), false);
  const books = readFileSync(join(root, "desktop/books-server.mjs"), "utf8");
  assert.match(books, /reviewBooksSql\(\{ localTrusted: sqlTrusted, role, text: body\.text, params: body\.params \}\)/);
});

test("the audit list hides SuperAdmin from other users and role pickers do not list it", () => {
  const login = { user_id: "superadmin-local", user_name: "SuperAdmin", action: "SUPERADMIN_LOGIN", entity_type: "Developer" };
  const invoice = { user_id: "u-admin", user_name: "Admin", action: "SAVE", entity_type: "Invoice" };
  assert.equal(auditRowHiddenFrom(login, "ADMIN"), true);
  assert.equal(auditRowHiddenFrom({ user_id: "u1", action: "SUPERADMIN_LOGIN_FAIL", entity_type: "Developer" }, "SALES"), true);
  assert.equal(auditRowHiddenFrom({ user_id: "u1", user_name: "SuperAdmin", action: "SAVE", entity_type: "Invoice" }, "VIEWER"), true);
  assert.equal(auditRowHiddenFrom(login, "SUPERADMIN"), false);
  assert.equal(auditRowHiddenFrom(invoice, "ADMIN"), false);
  const masters = readFileSync(join(root, "src/lib/server/masters.ts"), "utf8");
  assert.match(masters, /auditRowHiddenFrom\(r, viewer\.role\)/);
  for (const file of [
    "src/routes/_authed/users.tsx",
    "src/lib/permissions.ts",
  ]) {
    const text = readFileSync(join(root, file), "utf8");
    assert.equal(/\[[^\]]*"SUPERADMIN"[^\]]*\]/.test(text), false, file);
  }
});
