import { money, moneyHalfUnit } from "./money.ts";
import type { AllocLine } from "./allocations.ts";

/** Fix 258: the largest leftover that is settled as a small discount. Kept between 0.01 and 1.00 (default 0.05). */
export const SMALL_BALANCE_DEFAULT = 0.05;
export function smallBalanceLimit(value: unknown): number {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  if (!Number.isFinite(n) || n <= 0) return SMALL_BALANCE_DEFAULT;
  return Math.min(1, Math.max(0.01, money(n)));
}

/** True for a leftover that is more than nothing and not more than the limit. */
export function isSmallLeftover(left: number, limit: number): boolean {
  const l = money(left);
  return l > moneyHalfUnit() && l <= money(limit) + 0.0001;
}

/**
 * Fix 268: settling a small leftover takes that amount off the customer's own balance. If the customer's balance is already lower than the
 * amount (a journal or receipt cleared it without marking the invoice), settling would push the customer below zero, so it is refused.
 */
export function customerCoversSettle(customerBalance: number, left: number): boolean {
  return money(customerBalance) + 0.0001 >= money(left);
}

export function customerTooLowMessage(customerName: string, customerBalance: number, invoiceNo: string, left: number): string {
  return `${customerName} has a balance of ${money(customerBalance).toFixed(2)}, which is lower than the ${money(left).toFixed(2)} left on ${invoiceNo}, so it was not settled. A journal or receipt may already have cleared it: check the customer's statement first.`;
}

export type SmallPlan = { lines: AllocLine[]; extra: number };

/**
 * What a receipt leaves on each invoice it is allocated to. `balances` maps invoice id to its balance before this
 * receipt. A leftover up to the limit is added to that allocation line; `extra` is the total added, which the
 * receipt takes as discount so the customer and the invoice end at exactly zero. Lines that leave more than the limit
 * are not touched.
 */
export function planSmallSettle(lines: AllocLine[], balances: Map<string, number>, limit: number): SmallPlan {
  let extra = 0;
  const out = lines.map((line) => {
    const bal = balances.get(line.id);
    if (bal === undefined) return line;
    const left = money(bal - line.amount);
    if (!isSmallLeftover(left, limit)) return line;
    extra = money(extra + left);
    return { ...line, amount: money(line.amount + left) };
  });
  return { lines: out, extra };
}
