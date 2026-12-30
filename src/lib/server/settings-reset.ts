// Fix 684: what "Reset section to defaults" would change. Read-only: the screen then saves the listed values through the normal
// Settings save (changed keys only, stale check, audit row).
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { resetPlan, type ResetChange } from "@/lib/settings-defaults";
import { mapSetting } from "./helpers";
import { settingsSaveBase } from "@/lib/settings-save";
import { maskSettingValue } from "@/lib/settings-audit";

export const settingsResetPreview = createServerFn({ method: "GET", name: "settings-reset.settingsResetPreview" })
  .middleware([authMiddleware])
  .validator((d: { section: string }) => ({ section: String(d?.section ?? "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "edit");
    const row = (await sql.query<{ row: Record<string, unknown> }>("select to_jsonb(s) as row from settings s where id = 'company'"))[0]?.row ?? {};
    const defaults: Record<string, string | null> = {};
    const cols = await sql.query<{ column_name: string; column_default: string | null }>(
      "select column_name, column_default from information_schema.columns where table_name = 'settings' and table_schema = current_schema()",
    );
    for (const c of cols) defaults[c.column_name] = c.column_default;
    const plan = resetPlan(data.section, row, defaults);
    const baseline = settingsSaveBase(mapSetting(row) as unknown as Record<string, unknown>, Object.fromEntries(plan.changes.map(({ key, to }) => [key, to])));
    const changes: ResetChange[] = plan.changes.map((c) => ({ ...c, from: maskSettingValue(c.key, c.from), to: c.to }));
    return {
      ok: Boolean(plan.section),
      section: plan.section?.id ?? data.section,
      label: plan.section?.label ?? "",
      changes,
      baseline,
      unchanged: plan.unchanged,
      skipped: plan.skipped,
    };
  });
