/**
 * Fix 411: Developer switch "Incl. VAT rate to 2 decimals" for the open company (every country). Stored in
 * settings.incl_vat_rate_2dp (null = not set = On). The licence admin's per-company switch writes the same column
 * (desktop/vat-line-switch.mjs, "inclRate.<company id>").
 */
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { asInclRate2dp, setInclRate2dp } from "@/lib/incl-vat";

async function requireDeveloper(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can change the incl. VAT rate switch");
  return staff;
}

/** settings.incl_vat_rate_2dp: true / false / null. Read through to_jsonb so books from before the column read null. */
export async function readInclRate2dp(sql: Sql): Promise<boolean | null> {
  try {
    const rows = await sql.query<{ v: unknown }>("select to_jsonb(s) -> 'incl_vat_rate_2dp' as v from settings s where id = 'company'");
    return asInclRate2dp(rows[0]?.v);
  } catch {
    return null;
  }
}

export const getInclVatRate = createServerFn({ method: "GET", name: "incl-vat-rate.get" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireDeveloper(sql, context.userId);
    const stored = await readInclRate2dp(sql);
    return { on: stored !== false, stored };
  });

export const setInclVatRate = createServerFn({ method: "POST", name: "incl-vat-rate.set" })
  .middleware([authMiddleware])
  .validator((d: { on: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireDeveloper(sql, context.userId);
    if (typeof data?.on !== "boolean") throw new Error("Choose On or Off");
    const before = await readInclRate2dp(sql);
    await sql.query("alter table settings add column if not exists incl_vat_rate_2dp boolean");
    await sql.query("update settings set incl_vat_rate_2dp = $1 where id = 'company'", [data.on]);
    setInclRate2dp(data.on);
    if ((before !== false) !== data.on) {
      await writeAudit(sql, staff, {
        action: "SET_INCL_VAT_RATE_2DP",
        entityType: "Developer",
        entityId: "incl-vat-rate",
        notes: `Incl. VAT rate to 2 decimals set to ${data.on ? "On (rate rounded to 2 decimals, amount = rate x qty)" : "Off (4-decimal rate)"}; saved documents keep their stored values`,
      });
    }
    return { on: data.on };
  });
