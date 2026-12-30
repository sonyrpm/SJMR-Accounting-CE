/**
 * What is still owed on a purchase bill after payments and debit notes (Fix 92).
 * A debit note lowers what the supplier is owed, so it lowers the bill's balance the same way a payment does. The sales side
 * has always done this with credit notes; the bill side forgot the debit notes when a payment was settled.
 */
import { money, statusFromBalance } from "./money.ts";

export function billOutstanding(total: unknown, paid: unknown, debited: unknown = 0) {
  const t = Number(total) || 0;
  const p = Math.max(0, Number(paid) || 0);
  const d = Math.max(0, Number(debited) || 0);
  return { paid: money(p), balance: money(Math.max(0, t - p - d)), status: statusFromBalance(t, p, d) };
}

/**
 * How far a stored bill balance is from total - paid - debit notes (read-only check, nothing is changed).
 * Fix 932: a debit note on a bill that is already paid leaves the vendor owing a refund: that bill is stored below zero on purpose
 * (total - paid - debit notes), or at zero when a payment was settled afterwards. Both are right.
 */
export function billBalanceDrift(row: { total_amount?: unknown; paid_amount?: unknown; debit_amount?: unknown; balance?: unknown; status?: unknown }): number {
  const status = String(row.status || "").toUpperCase();
  if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") return 0;
  const stored = Number(row.balance) || 0;
  const refund = money((Number(row.total_amount) || 0) - (Number(row.paid_amount) || 0) - (Number(row.debit_amount) || 0));
  if (refund < 0 && (Number(row.debit_amount) || 0) > 0 && money(stored - refund) === 0) return 0;
  const want = billOutstanding(row.total_amount, row.paid_amount, row.debit_amount).balance;
  return money(stored - want);
}
