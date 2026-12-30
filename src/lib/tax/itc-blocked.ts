/**
 * India GST: a bill whose input tax credit is blocked (Section 17(5): the tax cannot be claimed).
 * The GST is then part of what the goods or service cost, so it is booked with the purchase itself and never on the
 * Input GST accounts. These helpers only reshape the numbers handed to the existing purchase journal and stock cost;
 * the journal still balances exactly and no balancing line is added.
 */
import { money } from "../money.ts";
import { allocateByWeights } from "./gst-split.ts";

export type CostLine = { itemId?: string | null; amount: number; vatAmount?: number; jobId?: string | null };

/** The bill as the journal sees it when credit is blocked: tax added to the lines, no tax left to post. */
export function blockedBillCost<T extends CostLine>(bill: { subtotal: number; vatAmount: number; items: T[] }) {
  return {
    subtotal: money(bill.subtotal + bill.vatAmount),
    vatAmount: 0,
    items: bill.items.map((line) => ({ ...line, amount: money(line.amount + (line.vatAmount || 0)) })),
  };
}

/**
 * Fix 645 (General company, part of the input tax recovered): the tax that is not recovered, and each line's share of it (by the
 * line's tax, else by its amount, in whole minor units). The share goes into the line's cost like a blocked bill.
 */
export function partialRecovery(tax: number, recoverPct: number, lines: Array<{ amount: number; vatAmount?: number }>): { recovered: number; notRecovered: number; shares: number[] } {
  const recovered = money((money(tax) * recoverPct) / 100);
  const notRecovered = money(money(tax) - recovered);
  const byTax = lines.some((l) => (l.vatAmount || 0) > 0);
  const shares = lines.length ? allocateByWeights(notRecovered, lines.map((l) => Math.max(0, byTax ? l.vatAmount || 0 : l.amount))) : [];
  return { recovered, notRecovered, shares };
}

/**
 * Fix 654: the input tax a reverse-charge return gives back when the bill recovered only `pct` %. The returns of one bill add up
 * exactly to the bill's recovered tax (the last one takes the rest); the part not recovered comes off the cost.
 */
export function rcReturnRecovered(input: { billTax: number; pct: number; before: number; beforeRecovered: number; share: number }): number {
  const billRecovered = money((money(input.billTax) * input.pct) / 100);
  const after = money(input.before + input.share);
  const target = after >= money(input.billTax) ? billRecovered : money((after * input.pct) / 100);
  return Math.max(0, Math.min(money(input.share), money(target - input.beforeRecovered)));
}

/** Stock unit cost (per unit as entered) with the line's blocked GST included. */
export function blockedUnitCost(enteredCost: number, lineTax: number, quantity: number): number {
  return quantity > 0 ? enteredCost + lineTax / quantity : enteredCost;
}

/** Credit may be blocked only on an ordinary taxed bill. Returns the refusal text, or "". */
export function blockedCreditProblem(requested: boolean, kind: string, taxAmount: number): string {
  if (!requested) return "";
  if (kind === "REVERSE") return "Input credit cannot be marked as blocked on a reverse-charge bill.";
  return kind === "STANDARD" && taxAmount > 0 ? "" : "NOT_APPLICABLE";
}
