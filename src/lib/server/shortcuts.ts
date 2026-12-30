import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff } from "@/lib/staff";
import { ensureKeyboardShortcutsSchema } from "@/lib/books-repair";
import { DEFAULT_SHORTCUTS, mergeShortcuts, type ShortcutMap } from "@/lib/shortcuts";

export const getKeyboardShortcuts = createServerFn({ method: "GET", name: "shortcuts.getKeyboardShortcuts" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    await ensureKeyboardShortcutsSchema(sql);
    const rows = await sql.query<{ action_key: string; combo: string }>(
      "select action_key, combo from keyboard_shortcuts where user_id = $1",
      [context.userId],
    );
    const saved: Partial<ShortcutMap> = {};
    for (const r of rows) {
      saved[r.action_key as keyof ShortcutMap] = r.combo;
    }
    return mergeShortcuts(saved);
  });

export const saveKeyboardShortcuts = createServerFn({ method: "POST", name: "shortcuts.saveKeyboardShortcuts" })
  .middleware([authMiddleware])
  .validator((d: { map: ShortcutMap }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    await ensureKeyboardShortcutsSchema(sql);
    const map = mergeShortcuts(data.map);
    for (const [action, combo] of Object.entries(map)) {
      await sql.query(
        `insert into keyboard_shortcuts (user_id, action_key, combo, updated_at)
         values ($1,$2,$3,now())
         on conflict (user_id, action_key) do update set combo = excluded.combo, updated_at = now()`,
        [context.userId, action, combo],
      );
    }
    return map;
  });

export const resetKeyboardShortcuts = createServerFn({ method: "POST", name: "shortcuts.resetKeyboardShortcuts" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    await ensureKeyboardShortcutsSchema(sql);
    await sql.query("delete from keyboard_shortcuts where user_id = $1", [context.userId]);
    for (const [action, combo] of Object.entries(DEFAULT_SHORTCUTS)) {
      await sql.query(
        `insert into keyboard_shortcuts (user_id, action_key, combo, updated_at)
         values ($1,$2,$3,now())`,
        [context.userId, action, combo],
      );
    }
    return { ...DEFAULT_SHORTCUTS };
  });
