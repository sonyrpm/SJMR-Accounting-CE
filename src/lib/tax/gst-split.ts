/**
 * India GST (P5): how a tax amount is shared over components, and which ledger lines a component split gives.
 * Pure. Used by the journals (one line per component account) and by credit / debit notes (their tax follows the
 * linked document's components).
 */
import { money, moneyDecimals } from "../money.ts";
import type { TaxComponentTotal } from "./types.ts";

/** Share `total` over the weights; the unit remainders go to the largest weights first. Sum is exactly `total`. */
export function allocateByWeights(total: number, weights: number[]): number[] {
  const unit = 10 ** moneyDecimals();
  const target = Math.round(money(total) * unit);
  const sum = weights.reduce((a, w) => a + Math.max(0, w), 0);
  if (!weights.length) return [];
  if (!(sum > 0)) return weights.map((_, i) => (i === 0 ? money(total) : 0));
  const exact = weights.map((w) => (Math.max(0, w) * target) / sum);
  const parts = exact.map((x) => Math.floor(x + 1e-9));
  let left = target - parts.reduce((a, p) => a + p, 0);
  const order = exact.map((_, i) => i).sort((a, b) => (exact[b] - Math.floor(exact[b])) - (exact[a] - Math.floor(exact[a])) || exact[b] - exact[a] || a - b);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length) {
    parts[order[k]] += 1;
    left -= 1;
  }
  return parts.map((p) => p / unit);
}

/** The components of a return or note: the linked document's components in proportion to their amounts. */
export function splitLikeLinked(vat: number, linked: { component: string; amount: number }[]): { component: string; amount: number }[] {
  const rows = linked.filter((r) => r.amount > 0);
  if (!rows.length) return [];
  const parts = allocateByWeights(vat, rows.map((r) => r.amount));
  return rows.map((r, i) => ({ component: r.component, amount: parts[i] })).filter((r) => r.amount > 0);
}

/** A note with no linked document: split by the state rule (inside the state: CGST + SGST / UTGST, between states: IGST). */
export function splitByStateRule(vat: number, intraState: boolean, utgst: boolean): { component: string; amount: number }[] {
  if (!intraState) return [{ component: "IGST", amount: money(vat) }];
  const [a, b] = allocateByWeights(vat, [1, 1]);
  return [{ component: "CGST", amount: a }, { component: utgst ? "UTGST" : "SGST", amount: b }].filter((r) => r.amount > 0);
}

/** Ledger tax lines of a document: one line per component and direction, using the pack's component accounts. */
export function taxLinesFor(
  components: TaxComponentTotal[],
  accountOf: (direction: "OUTPUT" | "INPUT", component: string) => string,
  side: { direction: "OUTPUT" | "INPUT"; as: "debit" | "credit"; label: string },
): { code: string; debit?: number; credit?: number; narration: string }[] {
  return components
    .filter((c) => c.direction === side.direction && c.amount > 0)
    .map((c) => ({ code: accountOf(c.direction, c.component), [side.as]: money(c.amount), narration: `${side.label} ${c.component}` }));
}
