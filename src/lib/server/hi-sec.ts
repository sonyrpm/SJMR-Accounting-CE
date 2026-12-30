import { replaceCompanyPin, type PinChange } from "@/lib/company-pin";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { appSql, asBool, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { verifyPassword } from "@/lib/password";
import { hasPerm } from "@/lib/permissions";
import { ensureStaff, requireModule, writeAudit } from "@/lib/staff";
import { isLanSql, lanHiSecStatus, verifyLanHiSec } from "@/lib/lan-sql";
import { skipHiSecPin } from "@/lib/hi-sec-pin";

/** Community Edition: legacy PIN detection. */
export const STARTING_HISEC_PIN = "0000";

export async function requireHiSec(sql: Sql, userId: string, pin: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  if (!skipHiSecPin(staff.role)) {
    const hidden = await sql.query<{ hide_delete_buttons?: boolean }>("select hide_delete_buttons from settings where id = 'company'");
    if (asBool(hidden[0]?.hide_delete_buttons)) throw new Error("Delete is switched off for staff. Ask the administrator.");
  }
  if (skipHiSecPin(staff.role)) return staff;
  if (!hasPerm(staff.permissions, "hiSec", "delete", staff.role)) {
    throw new Error("You do not have Delete Access (Hi-Sec). Tick it in Users & roles, then try again.");
  }
  if (isLanSql(sql)) {
    const checked = await verifyLanHiSec(pin);
    if (!checked.ok) throw new Error(checked.error || "Wrong Hi-Sec PIN");
    return staff;
  }
  const rows = await sql.query<{ hi_sec_pin?: string }>("select hi_sec_pin from settings where id = 'company'");
  const stored = asStr((rows[0] as { hi_sec_pin?: string } | undefined)?.hi_sec_pin);
  if (!stored) throw new Error("Set a Hi-Sec PIN in Users & access first");
  const ok = await verifyPassword(String(pin || ""), stored);
  if (!ok) throw new Error("Wrong Hi-Sec PIN");
  return staff;
}

export const hiSecStatus = createServerFn({ method: "GET", name: "hi-sec.hiSecStatus" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "database", "view");
    if (isLanSql(sql)) {
      const status = await lanHiSecStatus();
      return { set: status.set, licence: status.licence, selfChange: status.selfChange, defaultPin: status.defaultPin };
    }
    const rows = await sql.query<{ hi_sec_pin?: string }>("select hi_sec_pin from settings where id = 'company'");
    const stored = asStr((rows[0] as { hi_sec_pin?: string } | undefined)?.hi_sec_pin);
    const defaultPin = stored ? await verifyPassword(STARTING_HISEC_PIN, stored) : false;
    return { set: Boolean(stored), licence: false, selfChange: false, defaultPin };
  });

/** Community Edition: tells an administrator that the company still uses the starting PIN 0000. Staff get { show: false }. */
export const hiSecDefaultWarning = createServerFn({ method: "GET", name: "hi-sec.hiSecDefaultWarning" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    const role = String(staff.role || "").toUpperCase();
    if (!staff.is_active || (role !== "ADMIN" && role !== "SUPERADMIN")) return { show: false };
    if (isLanSql(sql)) {
      const status = await lanHiSecStatus();
      return { show: !status.licence && status.defaultPin };
    }
    const rows = await sql.query<{ hi_sec_pin?: string }>("select hi_sec_pin from settings where id = 'company'");
    const stored = asStr((rows[0] as { hi_sec_pin?: string } | undefined)?.hi_sec_pin);
    return { show: stored ? await verifyPassword(STARTING_HISEC_PIN, stored) : false };
  });

export const verifyHiSecPin = createServerFn({ method: "POST", name: "hi-sec.verifyHiSecPin" })
  .middleware([authMiddleware])
  .validator((d: { pin: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.pin || ""));
    return { ok: true };
  });

export const setHiSecPin = createServerFn({ method: "POST", name: "hi-sec.setHiSecPin" })
  .middleware([authMiddleware])
  .validator((d: PinChange) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!staff.is_active || staff.role !== "ADMIN") throw new Error("Only an active administrator can change the Hi-Sec PIN.");
    if (isLanSql(sql) && (await lanHiSecStatus()).licence) throw new Error("This company uses a managed PIN.");
    const action = await replaceCompanyPin(sql, context.userId, data);
    await writeAudit(sql, staff, { action, entityType: "CompanySecurity", entityId: "hi-sec", notes: "Hi-Sec PIN updated" });
    return { ok: true };
  });

const DB_ENTITY = new Set(["AuditTrail", "Database"]);
const DB_ACTIONS = /^(PURGE_|RESET_|CLEAR_|RESTORE_|BACKUP_|LOCK_|UNLOCK_|NEW_DATABASE|DELETE_DATABASE)/i;

export function isDatabaseAuditRow(action: string, entityType: string) {
  return DB_ENTITY.has(entityType) || DB_ACTIONS.test(action);
}
