import { money, num } from "@/lib/money";

/** Settings → Tax: what happens when an invoice is edited below the amount already received or credited. */
export type BelowPaidPolicy = "BLOCK" | "CREDIT";

export function belowPaidPolicy(raw: unknown): BelowPaidPolicy {
  return String(raw || "").trim().toUpperCase() === "CREDIT" ? "CREDIT" : "BLOCK";
}

/** What an unpaid-terms invoice adds to the customer balance. Negative = customer credit. */
export function invoiceCustomerEffect(total: unknown, paid: unknown, credited: unknown): number {
  return money(num(total) - num(paid) - num(credited));
}

/** Amount received or credited above the invoice total, kept as customer credit. */
export function invoiceExcessCredit(total: unknown, paid: unknown, credited: unknown): number {
  return money(Math.max(0, num(paid) + num(credited) - num(total)));
}

/**
 * What a saved invoice row added to the customer balance.
 * Rows saved before this setting have no excess_credit (null): they added only their balance.
 */
export function storedCustomerEffect(balance: unknown, excessCredit: unknown): number {
  return money(num(balance) - (excessCredit == null ? 0 : num(excessCredit)));
}

/** Empty when the edit may be saved; otherwise the message shown to the user. */
export function belowPaidError(policy: BelowPaidPolicy, total: unknown, paid: unknown, credited: unknown): string {
  const settled = money(num(paid) + num(credited));
  const next = money(total);
  if (policy === "CREDIT" || next >= settled - 0.005) return "";
  return `This invoice already has ${settled.toFixed(2)} received or credited. The new total ${next.toFixed(2)} is lower. Reduce or delete the receipt or credit note first, or change Settings → Tax → Invoice below amount received.`;
}
