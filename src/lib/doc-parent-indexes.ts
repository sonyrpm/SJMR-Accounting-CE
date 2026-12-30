import type { Sql } from "@/lib/db";

/**
 * Fix 711: indexes on the parent link of document lines (and on the supplier of a bill). Opening a quotation, proforma, purchase
 * order, delivery note or bill read every line of that kind to find its own; a supplier's bills read every bill. Invoice lines
 * and credit note lines already had theirs. Only speed-ups: same rows; a table missing in older books, or an index that cannot
 * be made, is skipped and everything works as before.
 */
export const DOC_PARENT_INDEXES = [
  "create index if not exists quotation_items_quotation_idx on quotation_items (quotation_id)",
  "create index if not exists proforma_items_proforma_idx on proforma_items (proforma_id)",
  "create index if not exists purchase_order_items_po_idx on purchase_order_items (po_id)",
  "create index if not exists delivery_note_items_note_idx on delivery_note_items (delivery_note_id)",
  "create index if not exists purchase_items_purchase_idx on purchase_items (purchase_id)",
  "create index if not exists purchases_supplier_idx on purchases (supplier_id)",
] as const;

export async function ensureDocParentIndexes(sql: Sql) {
  for (const ddl of DOC_PARENT_INDEXES) {
    await sql.query(ddl).catch(() => undefined);
  }
}
