import { allocationTotal, type AllocLine } from "@/lib/allocations";
import { money } from "@/lib/money";

export function allocationRequirement(allocations: AllocLine[], discount: number) {
  return money(allocationTotal(allocations) - money(discount));
}

/** The amount of a new voucher that nobody typed: the ticked documents less the discount. Nothing ticked = 0, even with a discount on screen. */
export function amountFromTicks(allocations: AllocLine[], discount: number) {
  return allocations.length ? allocationRequirement(allocations, discount) : 0;
}

/** Fix 864: a typed amount stays as it is and the documents are paid out of it; without one the ticks add the amount up. */
export function isTypedAmount(raw: unknown) {
  return Number(raw) > 0;
}

/**
 * Fix 864: the discount of a typed amount changed, so the money for the ticked documents went from `was` to `pool`.
 * Money that was used up stays used up (a document that got only a part takes the rest); less money takes it back from the last document.
 * `rooms` = what is outstanding on each document.
 */
export function refitLines(lines: AllocLine[], rooms: ReadonlyMap<string, number>, was: number, pool: number): AllocLine[] {
  const total = allocationTotal(lines);
  let extra = money(money(pool) - total);
  if (extra === 0 || (extra > 0 && total < money(was))) return lines;
  const out = lines.map((line) => ({ ...line }));
  for (const line of extra > 0 ? out : [...out].reverse()) {
    const change = extra > 0 ? Math.min(extra, Math.max(0, money((rooms.get(line.id) || 0) - line.amount))) : Math.max(extra, -line.amount);
    line.amount = money(line.amount + change);
    extra = money(extra - change);
  }
  return out.filter((line) => line.amount > 0);
}

export function discountCapMessage(allocations: AllocLine[], discount: number) {
  const selected = allocationTotal(allocations);
  const disc = money(discount);
  if (disc - selected > 0.009) {
    return `Settlement discount (${disc.toFixed(2)}) is more than the selected settlement (${selected.toFixed(2)}).`;
  }
  return null;
}
