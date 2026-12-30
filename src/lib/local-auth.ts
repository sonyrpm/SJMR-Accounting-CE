import { hashPassword, verifyPassword } from "@/lib/password";
import { persistLocalUser } from "@/lib/local-session";
import { asBool, asStr } from "@/lib/app-db";
import { defaultsForRole, stringifyPermissions, assertStaffRole } from "@/lib/permissions";
import { nid } from "@/lib/ids";
import type { Staff } from "@/lib/types";
import type { AppUser } from "@/lib/auth/use-current-user";
import type { Sql } from "@/lib/db";
import {
  isSuperAdminUser,
} from "@/lib/super-admin";

function mapStaff(row: Record<string, unknown>): Staff {
  return {
    id: asStr(row.id),
    user_id: asStr(row.user_id),
    username: row.username == null ? null : asStr(row.username),
    name: asStr(row.name),
    email: row.email == null ? null : asStr(row.email),
    role: asStr(row.role) || "VIEWER",
    permissions: asStr(row.permissions) || "{}",
    is_active: asBool(row.is_active),
    must_change_password: asBool(row.must_change_password),
  };
}

export function staffToUser(staff: Staff): AppUser {
  return {
    id: staff.user_id,
    displayName: staff.name,
    primaryEmail: staff.email,
    profileImageUrl: null,
    isDevFallback: false,
  };
}

async function getSql(): Promise<Sql> {
  const { getLocalSql } = await import("@/lib/local-db");
  return getLocalSql();
}

async function lookupStaff(sql: Sql, user: string) {
  return sql.query<Record<string, unknown>>(
    `select * from staff_users
     where lower(coalesce(username, '')) = $1 or lower(coalesce(email, '')) = $1
     limit 1`,
    [user],
  );
}

const NET_SESSION = "sjmr.net-session";
const DEVICE_KEY = "sjmr-device-id";

export function deviceId(): string {
  if (typeof window === "undefined") return "";
  try {
    let id = localStorage.getItem(DEVICE_KEY) || "";
    if (!/^[A-Za-z0-9-]{16,80}$/.test(id)) {
      id = nid();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

export function netSessionId(): string {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(NET_SESSION) || localStorage.getItem(NET_SESSION) || "";
  } catch {
    return "";
  }
}

function writeNetSession(id: string) {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(NET_SESSION, id);
  } catch {
    /* ignore */
  }
  try {
    localStorage.setItem(NET_SESSION, id);
  } catch {
    /* ignore */
  }
}

function resetOfficePrintOffer() {
  if (typeof window === "undefined") return;
  try { window.dispatchEvent(new Event("sjmr-print-offer-reset")); } catch { /* ignore */ }
}

export function clearNetSession() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(NET_SESSION);
  } catch {
    /* ignore */
  }
  try {
    localStorage.removeItem(NET_SESSION);
  } catch {
    /* ignore */
  }
  resetOfficePrintOffer();
}

/** Same-origin child windows only. Does not replace a session this window already has. */
export function adoptNetSession(id: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return;
  if (netSessionId()) return;
  writeNetSession(id);
}

/** Fix 177: give this window back the network sign-in it remembered for a company. The main PC still checks it on the next call. */
export function restoreNetSession(id: string): boolean {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return false;
  writeNetSession(id);
  return true;
}

const FAIL = "Wrong password";
export const MAIN_PC_UNREACHABLE = "Could not reach the main PC. Check the VPN and try again.";

export class DuplicateSignInError extends Error {
  code: "idle" | "in-use";
  sessions: Array<{ ip: string; via: string; app: string; lastActive: string; status: string }>;
  constructor(
    message: string,
    code: "idle" | "in-use",
    sessions: Array<{ ip: string; via: string; app: string; lastActive: string; status: string }>,
  ) {
    super(message);
    this.name = "DuplicateSignInError";
    this.code = code;
    this.sessions = sessions;
  }
}

export async function signInLocal(username: string, password: string, opts?: { force?: boolean }): Promise<Staff> {
  const user = username.trim().toLowerCase();
  const pass = password;
  if (isSuperAdminUser(user)) throw new Error("Developer sign-in is unavailable in the Community Edition.");
  if (!user) throw new Error("Username is required");
  if (!pass) throw new Error("Password is required");

  const { readDesktopMeta } = await import("@/lib/lan-sql");
  const desktop = await readDesktopMeta();
  if (desktop) {
    let res: Response;
    try {
      res = await fetch("/__desktop/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(deviceId() ? { "x-sjmr-device": deviceId() } : {}),
        },
        body: JSON.stringify({ username: user, password: pass, force: opts?.force === true }),
      });
    } catch {
      throw new Error(MAIN_PC_UNREACHABLE);
    }
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      staff?: Record<string, unknown>;
      error?: string;
      sessionId?: string;
      code?: string;
      sessions?: Array<{ ip: string; via: string; app: string; lastActive: string; status: string }>;
    };
    if (res.status === 409 && (body.code === "idle" || body.code === "in-use")) {
      throw new DuplicateSignInError(body.error || FAIL, body.code, Array.isArray(body.sessions) ? body.sessions : []);
    }
    if (!res.ok || body.ok === false || !body.staff) {
      if (!body.error && res.status >= 500) throw new Error(MAIN_PC_UNREACHABLE);
      throw new Error(body.error || FAIL);
    }
    if (body.sessionId) writeNetSession(body.sessionId);
    const staff = mapStaff(body.staff);
    persistLocalUser(staffToUser(staff));
    resetOfficePrintOffer();
    return staff;
  }

  const sql = await getSql();
  const rows = await lookupStaff(sql, user);
  const row = rows[0];
  if (!row) throw new Error("Unknown user");
  if (!asBool(row.is_active)) throw new Error("This account is disabled");
  const stored = row.password_hash ? asStr(row.password_hash) : "";
  const ok = await verifyPassword(pass, stored);
  if (!ok) throw new Error(FAIL);
  if (!stored.startsWith("pbkdf2$")) {
    try {
      const upgraded = await hashPassword(pass);
      await sql.query("update staff_users set password_hash = $1, updated_at = now() where id = $2", [
        upgraded,
        row.id,
      ]);
    } catch {
      /* keep signing in even if upgrade fails */
    }
  }
  const staff = mapStaff(row);
  persistLocalUser(staffToUser(staff));
  resetOfficePrintOffer();
  return staff;
}

export async function changeOwnPassword(current: string, next: string): Promise<void> {
  const pass = String(next || "");
  if (pass.length < 4) throw new Error("Password must be at least 4 characters");
  const { readDesktopMeta } = await import("@/lib/lan-sql");
  const desktop = await readDesktopMeta();
  if (desktop) {
    const res = await fetch("/__desktop/change-password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(deviceId() ? { "x-sjmr-device": deviceId() } : {}),
      },
      body: JSON.stringify({ current, next: pass, sessionId: netSessionId() }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || body.ok === false) throw new Error(body.error || "Could not change password");
    return;
  }
  const sql = await getSql();
  const { peekLocalUser } = await import("@/lib/local-session");
  const me = peekLocalUser();
  if (!me?.id) throw new Error("Sign in first");
  const rows = await sql.query<Record<string, unknown>>(
    "select * from staff_users where user_id = $1 limit 1",
    [me.id],
  );
  const row = rows[0];
  if (!row) throw new Error("Unknown user");
  const stored = row.password_hash ? asStr(row.password_hash) : "";
  if (!(await verifyPassword(current, stored))) throw new Error("Current password is wrong");
  const username = asStr(row.username).toLowerCase();
  if (username === "admin" && pass === "admin") throw new Error("Choose a password that is not the default");
  const hash = await hashPassword(pass);
  try {
    await sql.query(
      "update staff_users set password_hash = $1, must_change_password = false, updated_at = now() where id = $2",
      [hash, row.id],
    );
  } catch {
    await sql.query("update staff_users set password_hash = $1, updated_at = now() where id = $2", [hash, row.id]);
  }
}

export async function createLocalStaff(input: {
  name: string;
  username: string;
  password: string;
  role: string;
  email?: string;
}) {
  const role = assertStaffRole(input.role || "VIEWER");
  const sql = await getSql();
  const username = input.username.trim().toLowerCase();
  if (!username) throw new Error("Username is required");
  if (username === "superadmin") throw new Error("That username already exists");
  if (!input.password || input.password.length < 4) throw new Error("Password must be at least 4 characters");
  const dup = await sql.query<{ id: string }>(
    "select id from staff_users where lower(coalesce(username,'')) = $1",
    [username],
  );
  if (dup[0]) throw new Error("That username already exists");
  const id = nid();
  const userId = `local-${id}`;
  const passwordHash = await hashPassword(input.password);
  await sql.query(
    `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active, password_hash)
     values ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
    [
      id,
      userId,
      username,
      input.name.trim() || username,
      input.email || null,
      role,
      stringifyPermissions(defaultsForRole(role)),
      passwordHash,
    ],
  );
  return { id, userId };
}
