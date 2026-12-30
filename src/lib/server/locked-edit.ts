import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";

/** Company-local setting. The signed-in server actor, never a client role, grants it. */
export const setAdminLockedEdit = createServerFn({ method: "POST", name: "locked-edit.setAdminLockedEdit" })
  .middleware([authMiddleware])
  .validator((data: { enabled: boolean; scope?: "journals" }) => {
    if (!data || typeof data.enabled !== "boolean") throw new Error("Choose On or Off.");
    return { enabled: data.enabled, scope: data.scope === "journals" ? "journals" as const : undefined };
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "database", "view");
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can change locked-transaction editing.");
    return withTx(sql, async () => {
      const journals = data.scope === "journals";
      const column = journals ? "admin_journal_edit_enabled" : "admin_locked_edit_enabled";
      // Fix 385: no table change when the column is already there. `alter table ... add column if not exists` still takes an exclusive
      // lock on settings and waited for every other session that was reading it (Owner: 2+ minutes). The columns are made at start-up.
      const have = await sql.query<{ n: number }>("select count(*)::int as n from information_schema.columns where table_schema = current_schema() and table_name = 'settings' and column_name = $1", [column]);
      if (!Number(have[0]?.n || 0)) await sql.query(journals ? "alter table settings add column if not exists admin_journal_edit_enabled boolean default true" : "alter table settings add column if not exists admin_locked_edit_enabled boolean not null default false");
      const old = await sql.query<{ enabled: boolean }>(`select ${column} as enabled from settings where id = 'company'`);
      if (!old[0]) throw new Error("Company settings were not found.");
      await sql.query(`update settings set ${column} = $1 where id = 'company'`, [data.enabled]);
      await writeAudit(sql, staff, { action: journals ? "ADMIN_JOURNAL_EDIT_ACCESS" : "ADMIN_LOCKED_EDIT_ACCESS", entityType: "Settings", entityId: "company", oldData: { enabled: old[0].enabled }, newData: { enabled: data.enabled }, notes: journals ? "Admin manual and tax journal edit/delete permission changed. Corrections retain reversals and audit history." : "Admin locked-transaction editing permission changed. Deletion permissions unchanged." });
      return { enabled: data.enabled };
    });
  });
