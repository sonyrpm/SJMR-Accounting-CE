/**
 * Fix 409 / Fix 481: Developer switch "UAE item line VAT rounding" for the open company. Stored in settings.vat_line_rounding
 * (null = not set = Off, per rate on summed lines per MoF e-invoicing guidelines v2.1; On = per line per FTA VATP006). The licence admin's per-company switch writes the same column (desktop/vat-line-switch.mjs).
 */
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { packMeta, setLineVatChoice } from "@/lib/tax/meta";
import { readLineVatChoice } from "@/lib/tax/active";

async function requireDeveloper(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can change the VAT rounding switch");
  return staff;
}

/** The pack of the open company works VAT out per line (UAE); the switch means nothing for other packs. */
function available(): boolean {
  try {
    return packMeta("").lineVat === true;
  } catch {
    return false;
  }
}

export const getVatLineRounding = createServerFn({ method: "GET", name: "vat-line-rounding.get" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireDeveloper(sql, context.userId);
    const stored = await readLineVatChoice(sql);
    let country: string;
    try {
      country = packMeta("").countryName;
    } catch {
      country = "";
    }
    return { available: available(), country, on: stored === true, stored };
  });

export const setVatLineRounding = createServerFn({ method: "POST", name: "vat-line-rounding.set" })
  .middleware([authMiddleware])
  .validator((d: { on: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireDeveloper(sql, context.userId);
    if (typeof data?.on !== "boolean") throw new Error("Choose On or Off");
    if (!available()) throw new Error("This switch is only for UAE companies.");
    const before = await readLineVatChoice(sql);
    await sql.query("alter table settings add column if not exists vat_line_rounding boolean");
    await sql.query("update settings set vat_line_rounding = $1 where id = 'company'", [data.on]);
    setLineVatChoice(data.on);
    if ((before === true) !== data.on) {
      await writeAudit(sql, staff, {
        action: "SET_VAT_LINE_ROUNDING",
        entityType: "Developer",
        entityId: "vat-line-rounding",
        notes: `UAE item line VAT rounding set to ${data.on ? "On (per line)" : "Off (per rate on summed lines)"}; saved documents keep their stored VAT`,
      });
    }
    return { on: data.on };
  });
