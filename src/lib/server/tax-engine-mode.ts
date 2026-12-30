import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { readTaxEngineMode } from "@/lib/server/line-taxes";
import { asTaxEngineMode } from "@/lib/tax/shadow";

async function rows(sql: Sql, text: string, params: unknown[] = []) {
  try {
    return await sql.query<Record<string, unknown>>(text, params);
  } catch {
    return [];
  }
}

async function requireDeveloper(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can use the tax engine settings");
  return staff;
}

/** Developer only. The tax calculation mode and the latest differences the shadow run found. */
export const getTaxEngineState = createServerFn({ method: "GET", name: "tax-engine-mode.getTaxEngineState" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireDeveloper(sql, context.userId);
    const log = await rows(
      sql,
      "select created_at, message, detail from developer_errors where source = 'tax-shadow' order by created_at desc limit 20",
    );
    return {
      mode: await readTaxEngineMode(sql),
      log: log.map((row) => ({ at: String(row.created_at ?? ""), message: String(row.message ?? ""), detail: String(row.detail ?? "") })),
    };
  });

/** Developer only. legacy (default), shadow (compare and log) or engine. */
export const setTaxEngineMode = createServerFn({ method: "POST", name: "tax-engine-mode.setTaxEngineMode" })
  .middleware([authMiddleware])
  .validator((d: { mode: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireDeveloper(sql, context.userId);
    const raw = String(data?.mode ?? "").trim().toLowerCase();
    if (raw !== "legacy" && raw !== "shadow" && raw !== "engine") throw new Error("Tax engine mode must be legacy, shadow or engine");
    const mode = asTaxEngineMode(raw);
    await sql.query("alter table settings add column if not exists tax_engine_mode text not null default 'legacy'");
    await sql.query("update settings set tax_engine_mode = $1 where id = 'company'", [mode]);
    await writeAudit(sql, staff, { action: "SET_TAX_ENGINE_MODE", entityType: "Developer", entityId: "tax-engine", notes: `Tax engine mode set to ${mode}` });
    return { mode };
  });
