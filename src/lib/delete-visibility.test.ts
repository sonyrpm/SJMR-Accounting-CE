import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rowDeleteAllowed } from "./delete-visibility.ts";
import { skipHiSecPin } from "./hi-sec-pin.ts";

const yes = () => true;
const no = () => false;
function can(moduleDelete: boolean, hiSec: boolean) {
  return (module: string, action: string) => {
    if (action !== "delete") return false;
    if (module === "hiSec") return hiSec;
    return moduleDelete;
  };
}

test("delete stays hidden for Admin when the app-wide flag is on, and stays shown for SuperAdmin", () => {
  assert.equal(rowDeleteAllowed(can(true, true), { hide_delete_buttons: true }, "jobs", true, "ADMIN"), false);
  assert.equal(rowDeleteAllowed(yes, { hide_delete_buttons: true }, "customers", true, "ADMIN"), false);
  assert.equal(rowDeleteAllowed(can(true, true), { hide_delete_buttons: true }, "jobs", true, "SUPERADMIN"), true);
  assert.equal(rowDeleteAllowed(yes, { hide_delete_buttons: true }, "customers", true, "SUPERADMIN"), true);
});

test("delete needs eligibility, module delete and Hi-Sec delete when the flag is off", () => {
  const settings = { hide_delete_buttons: false };
  assert.equal(rowDeleteAllowed(can(true, true), settings, "invoices", true), true);
  assert.equal(rowDeleteAllowed(can(true, true), settings, "journals", false), false);
  assert.equal(rowDeleteAllowed(can(false, true), settings, "purchases", true), false);
  assert.equal(rowDeleteAllowed(can(true, false), settings, "payroll", true), false);
  assert.equal(rowDeleteAllowed(no, settings, "vendors", true), false);
});

test("requireHiSec lets SuperAdmin through with no PIN and still refuses Admin", () => {
  assert.equal(skipHiSecPin("SUPERADMIN"), true);
  assert.equal(skipHiSecPin("ADMIN"), false);
  assert.equal(skipHiSecPin(""), false);
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "server/hi-sec.ts"), "utf8");
  const fn = src.slice(src.indexOf("export async function requireHiSec"), src.indexOf("export const hiSecStatus"));
  const allow = fn.indexOf("if (skipHiSecPin(staff.role)) return staff;");
  assert.ok(allow > 0);
  assert.ok(allow < fn.indexOf("verifyLanHiSec"));
  assert.ok(allow < fn.indexOf("verifyPassword"));
  assert.match(fn, /Wrong Hi-Sec PIN/);
  assert.match(fn, /hide_delete_buttons/);
  assert.match(fn, /Delete is switched off for staff\. Ask the administrator\./);
  assert.ok(fn.indexOf("hide_delete_buttons") < allow);
});

test("a SuperAdmin session left in the window does not change delete for a staff sign-in", async () => {
  const g = globalThis as { sessionStorage?: unknown };
  const before = g.sessionStorage;
  g.sessionStorage = { getItem: (key: string) => (key === "sjmr.superadmin-session" ? "stale" : null) };
  try {
    const { deleteButtonsHidden } = await import("./delete-visibility.ts");
    assert.equal(deleteButtonsHidden({ hide_delete_buttons: true }, "ADMIN"), true);
    assert.equal(deleteButtonsHidden({ hide_delete_buttons: true }, "SUPERADMIN"), false);
    assert.equal(deleteButtonsHidden({ hide_delete_buttons: true }, ""), false);
  } finally {
    g.sessionStorage = before;
  }
  const root = dirname(fileURLToPath(import.meta.url));
  const hiSec = readFileSync(join(root, "hi-sec.ts"), "utf8");
  assert.match(hiSec, /if \(who && who !== "SUPERADMIN"\) return false;/);
  assert.match(hiSec, /confirmHiSecDelete\(message: string, role\?: string \| null\)/);
  const form = readFileSync(join(root, "../components/login-form.tsx"), "utf8");
  assert.match(form, /sessionStorage\.removeItem\("sjmr\.superadmin-session"\)/);
  const actions = readFileSync(join(root, "../components/row-actions.tsx"), "utf8");
  assert.match(actions, /\.catch\(\(err: unknown\) => setPdfError/);
  assert.doesNotMatch(actions, /onSelect: \(\) => onDelete\?\.\(\)/);
  const invoices = readFileSync(join(root, "../routes/_authed/invoices/index.tsx"), "utf8");
  assert.match(invoices, /confirmHiSecDelete\(`Delete \$\{i\.invoiceNo\}\?`, staff\?\.role\)/);
});
