import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff } from "@/lib/staff";
import { readCompanyProfile } from "@/lib/tax/profile";

/** Developer only, read only. The country, tax regime and currency precision this company's books carry. */
export const getCompanyTaxProfile = createServerFn({ method: "GET", name: "tax-profile.getCompanyTaxProfile" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can see the country settings");
    return readCompanyProfile(sql);
  });
