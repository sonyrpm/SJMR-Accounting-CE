import type { Sql } from "@/lib/db";

/** Additive allocation columns. Existing rows keep their paid effect. Duplicates are left in place. */
export async function ensureAllocationEffects(sql: Sql) {
  await sql.query("alter table receipt_allocations add column if not exists paid_effect double precision");
  await sql.query("update receipt_allocations set paid_effect = amount where paid_effect is null");
  await sql.query("alter table vendor_payment_allocations add column if not exists paid_effect double precision");
  await sql.query("update vendor_payment_allocations set paid_effect = amount where paid_effect is null");
  for (const text of [
    "create unique index if not exists receipt_alloc_pair_uidx on receipt_allocations (receipt_id, invoice_id)",
    "create unique index if not exists vp_alloc_pair_uidx on vendor_payment_allocations (payment_id, purchase_id)",
  ]) {
    try { await sql.query(text); } catch { /* duplicate pairs stay visible for review */ }
  }
}
