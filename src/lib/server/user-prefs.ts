// Fix 689: each signed-in user reads and changes only their own preferences. No Settings permission is needed.
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import { onceSchema } from "@/lib/schema-ready";
import type { Sql } from "@/lib/db";
import { applyPrefsPatch, parseUserPrefs, type UserPrefs } from "@/lib/user-prefs";

export const USER_PREFS_TABLE =
  "create table if not exists user_preferences (staff_id text primary key, prefs text not null default '{}', updated_at timestamptz not null default now())";

async function ensureTable(sql: Sql) {
  await onceSchema(sql, "user-preferences", async () => {
    await sql.query(USER_PREFS_TABLE);
  });
}

async function me(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  return staff;
}

async function readPrefs(sql: Sql, staffId: string): Promise<UserPrefs> {
  const rows = await sql.query<{ prefs: string }>("select prefs from user_preferences where staff_id = $1", [staffId]);
  return parseUserPrefs(rows[0]?.prefs);
}

export const getMyPreferences = createServerFn({ method: "GET", name: "user-prefs.getMyPreferences" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ prefs: UserPrefs }> => {
    const sql = await appSql();
    const staff = await me(sql, context.userId);
    await ensureTable(sql);
    return { prefs: await readPrefs(sql, staff.id) };
  });

export const saveMyPreferences = createServerFn({ method: "POST", name: "user-prefs.saveMyPreferences" })
  .middleware([authMiddleware])
  .validator((d: { patch: Record<string, unknown> }) => ({ patch: d?.patch }))
  .handler(async ({ data, context }): Promise<{ prefs: UserPrefs }> => {
    const sql = await appSql();
    const staff = await me(sql, context.userId);
    await ensureTable(sql);
    // one transaction: the row and its audit line are saved together or not at all
    const saved = await withTx(sql, async () => {
      const before = await readPrefs(sql, staff.id);
      const next = applyPrefsPatch(before, data.patch);
      await sql.query(
        "insert into user_preferences (staff_id, prefs, updated_at) values ($1, $2, now()) on conflict (staff_id) do update set prefs = excluded.prefs, updated_at = now()",
        [staff.id, JSON.stringify(next)],
      );
      await writeAudit(sql, staff, {
        action: "USER_PREFERENCES",
        entityType: "Staff",
        entityId: staff.id,
        notes: `Changed own preferences: ${Object.keys(data.patch ?? {}).sort().join(", ")}`,
        oldData: before,
        newData: next,
      });
      return next;
    });
    return { prefs: saved };
  });
