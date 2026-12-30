import { writeAudit } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { stringifyPermissions, fullPerm, MODULES } from "@/lib/permissions";
import { canUseSuperAdminOnHost } from "@/lib/super-admin-host";
import { emptyAttempt, noteAttempt, type AttemptState } from "@/lib/attempt-lock";

export { canUseSuperAdminOnHost, isLoopbackHost, isPrivateOfficeHost } from "@/lib/super-admin-host";

export const SUPER_ADMIN_USERNAME = "superadmin";
export const SUPER_ADMIN_ID = "superadmin-local";
export const SUPER_ADMIN_USER_ID = "superadmin-local";

export const SUPERADMIN_MAIN_PC_ONLY = "SuperAdmin can only sign in on the main PC.";
export const SUPERADMIN_LOCKED = "Too many SuperAdmin attempts. Try again in 10 minutes.";

export function isSuperAdminUser(username: string) {
  return String(username || "").trim().toLowerCase() === SUPER_ADMIN_USERNAME;
}

export function isSuperAdminId(id: string | null | undefined) {
  return String(id || "") === SUPER_ADMIN_ID || String(id || "") === SUPER_ADMIN_USER_ID;
}

export function superAdminStaff(): Staff {
  const perms: Record<string, ReturnType<typeof fullPerm>> = {};
  for (const m of MODULES) perms[m.key] = fullPerm();
  perms.hiSec = fullPerm();
  perms.database = fullPerm();
  return {
    id: SUPER_ADMIN_ID,
    user_id: SUPER_ADMIN_USER_ID,
    username: "SuperAdmin",
    name: "SuperAdmin",
    email: null,
    role: "SUPERADMIN",
    permissions: stringifyPermissions(perms),
    is_active: true,
    must_change_password: false,
  };
}

function lockKey() {
  return "sjmr.superadmin-lock";
}

function readLock(): AttemptState {
  if (typeof window === "undefined") return emptyAttempt();
  try {
    const raw = localStorage.getItem(lockKey());
    if (!raw) return emptyAttempt();
    const p = JSON.parse(raw) as Partial<AttemptState>;
    return {
      n: Number(p.n || 0),
      until: Number(p.until || 0),
      started: Number(p.started || 0),
    };
  } catch {
    return emptyAttempt();
  }
}

function writeLock(state: AttemptState) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(lockKey(), JSON.stringify({ n: state.n, until: state.until, started: state.started }));
  } catch {
    /* ignore */
  }
}

export function superAdminLocked(): boolean {
  return readLock().until > Date.now();
}

export function noteSuperAdminFail() {
  const next = noteAttempt(readLock());
  writeLock(next);
  return { n: next.n, locked: next.locked };
}

export function clearSuperAdminFails() {
  writeLock(emptyAttempt());
}

export function canUseSuperAdmin() {
  if (typeof window === "undefined") return true;
  const office = (window as Window & { sjmrOffice?: { isClient?: boolean } }).sjmrOffice;
  return canUseSuperAdminOnHost(window.location.hostname, office?.isClient);
}

export async function logSuperAdminEvent(
  sql: Sql | null,
  action: string,
  notes: string,
  ok: boolean,
) {
  if (!sql) return;
  try {
    await writeAudit(sql, superAdminStaff(), {
      action,
      entityType: "Developer",
      entityId: SUPER_ADMIN_ID,
      entityNo: ok ? "OK" : "FAIL",
      notes,
    });
  } catch {
    /* never block login on audit */
  }
}
