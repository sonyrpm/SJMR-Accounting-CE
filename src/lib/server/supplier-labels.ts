import type { Sql } from "@/lib/db";
import { asStr } from "@/lib/app-db";
import { supplierBillLabel } from "@/lib/supplier-bill";

/** Visible labels for purchase ids. Does not read or write purchase_no. */
export async function supplierLabelsByPurchaseId(sql: Sql, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  const map = new Map<string, string>();
  if (!unique.length) return map;
  const ph = unique.map((_, i) => `$${i + 1}`).join(",");
  const rows = await sql.query<Record<string, unknown>>(
    `select id, supplier_inv_no from purchases where id in (${ph})`,
    unique,
  ).catch(() => []);
  for (const row of rows) map.set(asStr(row.id), supplierBillLabel(row.supplier_inv_no));
  return map;
}
