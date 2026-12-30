import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import { ensureStockSchema, stockValuationMethod } from "@/lib/stock";
import { postLegacyReconciliation, scanLegacyShortages } from "@/lib/stock-shortage";
import { requireHiSec } from "@/lib/server/hi-sec";

async function requireDeveloper(sql: Awaited<ReturnType<typeof appSql>>, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can correct the cost of earlier sales");
  return staff;
}

/** Developer only, read only. Sales saved before stock existed whose cost of sales was never corrected, and what the correction would be. */
export const scanStockShortages = createServerFn({ method: "GET", name: "stock-shortage.scanStockShortages" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireDeveloper(sql, context.userId);
    await ensureStockSchema(sql);
    const method = await stockValuationMethod(sql);
    const { rows } = await scanLegacyShortages(sql, method);
    return {
      method,
      rows: rows.map((row) => ({
        moveId: row.moveId,
        saleId: row.saleId,
        saleRef: row.saleRef,
        date: row.date,
        itemName: row.itemName,
        qtyShort: row.qtyShort,
        qtyCovered: row.qtyCovered,
        qtyStillShort: row.qtyStillShort,
        provisional: row.provisional,
        trueCost: row.trueCost,
        adjust: row.adjust,
        receipts: row.covers.map((cover) => cover.receiptRef).join(", "),
        problem: row.problem,
      })),
    };
  });

/** Developer only. Posts the cost corrections for the chosen sales (each its own journal; nothing posted is edited). Asks for the Hi-Sec PIN. */
export const postStockShortages = createServerFn({ method: "POST", name: "stock-shortage.postStockShortages" })
  .middleware([authMiddleware])
  .validator((d: { moveIds: string[]; hiSecPin?: string }) => ({ moveIds: Array.isArray(d?.moveIds) ? d.moveIds.map(String) : [], hiSecPin: String(d?.hiSecPin || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, data.hiSecPin);
    const staff = await requireDeveloper(sql, context.userId);
    if (!data.moveIds.length) throw new Error("Choose at least one sale");
    await ensureStockSchema(sql);
    const method = await stockValuationMethod(sql);
    return withTx(sql, async () => {
      const result = await postLegacyReconciliation(sql, method, data.moveIds);
      await writeAudit(sql, staff, {
        action: "STOCK_COST_RECONCILED_BULK",
        entityType: "Developer",
        entityId: "stock-shortage",
        amount: result.adjust,
        notes: `${result.posted} sale(s) corrected, ${result.skipped.length} skipped`,
      });
      return result;
    });
  });
