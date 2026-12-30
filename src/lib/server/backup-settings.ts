import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { makeOwnBackupKey } from "../../../desktop/backup-codec.mjs";

/** Company-local Developer switch; never accept the role from the request. */
export const setBackupEncryption = createServerFn({ method: "POST", name: "backup-settings.setBackupEncryption" })
  .middleware([authMiddleware])
  .validator((data: { enabled: boolean }) => {
    if (!data || typeof data.enabled !== "boolean") throw new Error("Choose On or Off.");
    return { enabled: data.enabled };
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "database", "view");
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can change backup encryption.");
    return withTx(sql, async () => {
      await sql.query("alter table settings add column if not exists backup_encryption_enabled boolean not null default true");
      const old = await sql.query<{ enabled: boolean }>("select backup_encryption_enabled as enabled from settings where id = 'company'");
      if (!old[0]) throw new Error("Company settings were not found.");
      await sql.query("update settings set backup_encryption_enabled = $1 where id = 'company'", [data.enabled]);
      await writeAudit(sql, staff, { action: "BACKUP_ENCRYPTION", entityType: "Settings", entityId: "company", oldData: old[0], newData: { enabled: data.enabled } });
      return { enabled: data.enabled };
    });
  });

/**
 * CE Fix 16: the company's own backup password. The password itself is never saved: only the key made from it, in the company settings, so
 * the automatic backups are locked too. An empty password switches it off. Administrator and Hi-Sec PIN.
 */
export const setBackupPassword = createServerFn({ method: "POST", name: "backup-settings.setBackupPassword" })
  .middleware([authMiddleware])
  .validator((data: { password: string; pin: string }) => {
    if (!data || typeof data.password !== "string" || data.password.length > 200 || typeof data.pin !== "string") throw new Error("Type the backup password.");
    return { password: data.password, pin: data.pin };
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "backup", "edit");
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can change the backup password.");
    await requireHiSec(sql, context.userId, data.pin);
    const key = data.password ? await makeOwnBackupKey(data.password) : "";
    return withTx(sql, async () => {
      const old = await sql.query<{ on: boolean }>("select coalesce(backup_own_key, '') <> '' as on from settings where id = 'company'");
      if (!old[0]) throw new Error("Company settings were not found.");
      await sql.query("update settings set backup_own_key = $1 where id = 'company'", [key]);
      await writeAudit(sql, staff, { action: "BACKUP_PASSWORD", entityType: "Settings", entityId: "company", oldData: { on: old[0].on === true }, newData: { on: Boolean(key) } });
      return { on: Boolean(key) };
    });
  });
