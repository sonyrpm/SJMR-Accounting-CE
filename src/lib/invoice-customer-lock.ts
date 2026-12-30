import type { Sql } from "@/lib/db";
import { moneyHalfUnit } from "@/lib/money";

export const CUSTOMER_LOCKED =
  "This invoice already has a receipt or credit note. The customer cannot be changed. Delete or re-link the receipt or credit note first.";

async function tableExists(sql: Sql, table: string): Promise<boolean> {
  const rows = await sql.query<{ t: string | null }>("select to_regclass($1)::text as t", [table]);
  return Boolean(rows[0]?.t);
}

async function countWhere(sql: Sql, table: string, invoiceId: string): Promise<number> {
  if (!(await tableExists(sql, table))) return 0;
  const rows = await sql.query<{ n: number }>(`select count(*)::int as n from ${table} where invoice_id = $1`, [invoiceId]);
  return Number(rows[0]?.n || 0);
}

/**
 * Receipts, receipt allocations and credit notes stay with the customer they were saved for.
 * Moving their invoice to another customer would leave both customer balances wrong, so it is refused.
 * Links with a zero paid effect count too. Nothing is moved automatically.
 */
export async function assertCustomerChangeAllowed(
  sql: Sql,
  opts: { invoiceId: string; fromCustomerId: string; toCustomerId: string; paid: number; credited: number },
): Promise<void> {
  if (String(opts.fromCustomerId || "") === String(opts.toCustomerId || "")) return;
  if (Number(opts.paid || 0) > moneyHalfUnit() || Number(opts.credited || 0) > moneyHalfUnit()) throw new Error(CUSTOMER_LOCKED);
  for (const table of ["receipts", "receipt_allocations", "credit_notes"]) {
    if ((await countWhere(sql, table, opts.invoiceId)) > 0) throw new Error(CUSTOMER_LOCKED);
  }
}
