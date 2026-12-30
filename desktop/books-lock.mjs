// Windows account lock for the books folder (Fix 110, switch "lock").
// Only this Windows user, Administrators and SYSTEM keep access; other accounts (Users, Everyone) lose it.
// The books service runs as the same user, so PGlite can still create, rename and delete its own files.
// An Administrator can always take the lock off, which is what the uninstaller does.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { aclPlan, nativeLayout } from "./native-cluster-setup.mjs";

const ADMINS = "*S-1-5-32-544";
const SYSTEM = "*S-1-5-18";

/** Folders the lock covers: the books folder and the default safety-copy folder. A folder the owner picked is never touched. */
export function lockTargets(root) {
  return [path.join(root, "books"), path.join(root, "safety-copies")].filter((dir) => fs.existsSync(dir));
}

export function lockArgs(dir, user) {
  return [dir, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`, `${ADMINS}:(OI)(CI)F`, `${SYSTEM}:(OI)(CI)F`, "/C", "/Q"];
}

export function unlockArgs(dir) {
  return [dir, "/reset", "/T", "/C", "/Q"];
}

export function currentWindowsUser() {
  const domain = String(process.env.USERDOMAIN || "").trim();
  const name = String(process.env.USERNAME || "").trim() || (() => {
    try {
      return os.userInfo().username;
    } catch {
      return "";
    }
  })();
  if (!name) return "";
  return domain ? `${domain}\\${name}` : name;
}

function runIcacls(args) {
  return new Promise((resolve) => {
    execFile("icacls", args, { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || "") + String(stderr || ""), error: err ? String(err.message || err) : "" });
    });
  });
}

function canUse(dir) {
  try {
    fs.readdirSync(dir);
    const probe = path.join(dir, `.sjmr-lock-check-${process.pid}`);
    fs.writeFileSync(probe, "x");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Locks each target for the current user. If the program cannot use a folder afterwards, that folder is
 * unlocked again at once, so the books are never closed to their own owner.
 */
export async function applyLock(root, { run = runIcacls, platform = process.platform, user = currentWindowsUser(), check = canUse } = {}) {
  if (platform !== "win32") return { ok: false, skipped: true, error: "The Windows lock is only available on Windows." };
  if (!user) return { ok: false, error: "The Windows user name could not be read." };
  const done = [];
  for (const dir of lockTargets(root)) {
    const res = await run(lockArgs(dir, user));
    if (!res.ok || !check(dir)) {
      await run(unlockArgs(dir));
      return { ok: false, error: `The lock on ${dir} was not applied and was undone. ${String(res.error || res.out || "").trim().slice(0, 200)}`.trim(), done };
    }
    done.push(dir);
  }
  return { ok: true, user, done };
}

/** Phase 6 slice 3: the PostgreSQL folders under books\native keep their own ACLs (the lock never uses /T; unlock re-applies them). */
export async function restoreNativeAcl(root, { run = runIcacls, user = currentWindowsUser() } = {}) {
  let layout;
  try { layout = nativeLayout(root); } catch { return { ok: true }; }
  if (!fs.existsSync(layout.dir)) return { ok: true };
  for (const args of aclPlan(layout, user)) {
    if (!fs.existsSync(args[0])) continue;
    const r = await run(args);
    if (!r.ok) return { ok: false, error: `The database folder permissions could not be restored. ${String(r.error || r.out || "").trim().slice(0, 200)}`.trim() };
  }
  return { ok: true };
}

export async function removeLock(root, { run = runIcacls, platform = process.platform, user = currentWindowsUser() } = {}) {
  if (platform !== "win32") return { ok: true, skipped: true, done: [] };
  const done = [];
  for (const dir of lockTargets(root)) {
    const res = await run(unlockArgs(dir));
    if (!res.ok) return { ok: false, error: `The lock on ${dir} could not be removed. ${String(res.error || res.out || "").trim().slice(0, 200)}`.trim(), done };
    done.push(dir);
  }
  // "/reset /T" also reset books\native (PostgreSQL data, app.pass, maint.pass): put their own ACLs back at once.
  const n = await restoreNativeAcl(root, { run, user });
  if (!n.ok) return { ok: false, error: n.error, done };
  return { ok: true, done };
}
