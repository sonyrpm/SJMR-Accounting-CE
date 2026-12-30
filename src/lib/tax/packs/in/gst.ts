/**
 * India GST (Phase 1, P1): the calculation of one document. Pure; not registered as a country yet.
 *  - Supply inside one state: CGST and SGST (UTGST for a union territory without a legislature), each half the rate.
 *  - Supply between states: IGST at the full rate.
 *  - Zero-rated (export, SEZ under a bond / LUT) and exempt supplies carry no tax.
 *  - Reverse charge: a purchase carries the tax as both output and input; a sale shows none.
 * Each tax component of each line is rounded to the currency unit on its own, so CGST and SGST of a line are equal.
 * The place of supply is a state code given by the document. It is never guessed.
 */
import { money, moneyDecimals } from "../../../money.ts";
import type { TaxComponentTotal, TaxContext, TaxLineResult, TaxResult } from "../../types.ts";
import { gstState } from "./states.ts";

export const GST_PACK_VERSION = "1";

/** Rates (percent) in force from 22 September 2025 (GST 2.0), including the special low rates. */
export const GST_SLABS_2025 = [0, 0.25, 1, 1.5, 3, 5, 18, 40];
/** Rates that ended on 22 September 2025; they stay valid for documents before that date. */
export const GST_SLABS_BEFORE_2025_09_22 = [0, 0.25, 1, 1.5, 3, 5, 12, 18, 28, 40];
export const GST_2_EFFECTIVE_DATE = "2025-09-22";

/** True when the rate is a GST slab for that document date. Used to warn on a typed rate; it never changes a calculation. */
export function isGstSlab(ratePct: number, date: string): boolean {
  const slabs = String(date || "") >= GST_2_EFFECTIVE_DATE ? GST_SLABS_2025 : GST_SLABS_BEFORE_2025_09_22;
  return slabs.some((slab) => Math.abs(slab - ratePct) < 1e-9);
}

/** The discount shared over the lines in proportion to their amounts; the remainder goes to the largest shares first. */
export function shareDiscount(amounts: number[], discount: number): number[] {
  const unit = 10 ** moneyDecimals();
  const base = amounts.map((a) => Math.round(money(a) * unit));
  const total = base.reduce((sum, a) => sum + a, 0);
  const target = Math.min(Math.max(Math.round(money(discount) * unit), 0), Math.max(total, 0));
  if (!(total > 0) || target === 0) return amounts.map(() => 0);
  const exact = base.map((a) => (a * target) / total);
  const shares = exact.map((x) => Math.floor(x + 1e-9));
  let remain = target - shares.reduce((sum, a) => sum + a, 0);
  const order = exact.map((x, i) => i).sort((a, b) => (exact[b] - Math.floor(exact[b])) - (exact[a] - Math.floor(exact[a])) || a - b);
  for (let k = 0; remain > 0 && order.length; k = (k + 1) % order.length) {
    shares[order[k]] += 1;
    remain -= 1;
  }
  return shares.map((s) => s / unit);
}

function requireState(label: string, code: unknown) {
  const state = gstState(code);
  if (!state) throw new Error(`${label} must be a GST state code (for example 27 for Maharashtra).`);
  return state;
}

export function computeGst(ctx: TaxContext): TaxResult {
  if (!ctx.lines.length) throw new Error("A document needs at least one line.");
  const kindIn = String(ctx.kind || "STANDARD").toUpperCase();
  const kind = kindIn === "ZERO" || kindIn === "EXEMPT" || kindIn === "REVERSE" ? kindIn : "STANDARD";
  const taxed = kind === "STANDARD" || (kind === "REVERSE" && ctx.role === "purchase");
  const subtotal = money(ctx.lines.reduce((sum, line) => sum + money(line.amount), 0));
  const discount = money(ctx.discount);
  const shares = shareDiscount(ctx.lines.map((line) => line.amount), discount);
  // the state codes are needed only when tax is charged
  let intra = true;
  let utgst = false;
  if (taxed) {
    const pos = requireState("The place of supply", ctx.placeOfSupply);
    const origin = requireState("The state of the supplier", ctx.originPlace);
    intra = pos.code === origin.code;
    utgst = pos.utgst;
  }
  const lines: TaxLineResult[] = ctx.lines.map((line, index) => {
    const taxable = money(money(line.amount) - shares[index]);
    const rate = Number(line.ratePct);
    if (!Number.isFinite(rate) || rate < 0) throw new Error("A tax rate must be a number of zero or more.");
    if (!taxed || !(rate > 0)) return { taxable, discountShare: shares[index], taxes: [] };
    if (!intra) return { taxable, discountShare: shares[index], taxes: [{ component: "IGST", ratePct: rate, amount: money((taxable * rate) / 100) }] };
    const half = money((taxable * rate) / 200);
    return {
      taxable,
      discountShare: shares[index],
      taxes: [
        { component: "CGST", ratePct: rate / 2, amount: half },
        { component: utgst ? "UTGST" : "SGST", ratePct: rate / 2, amount: half },
      ],
    };
  });
  const byComponent = new Map<string, number>();
  for (const line of lines) for (const tax of line.taxes) byComponent.set(tax.component, money((byComponent.get(tax.component) || 0) + tax.amount));
  const components: TaxComponentTotal[] = [];
  for (const [component, amount] of byComponent) {
    if (ctx.role === "sale") components.push({ component, direction: "OUTPUT", amount });
    else if (kind === "REVERSE") components.push({ component, direction: "OUTPUT", amount }, { component, direction: "INPUT", amount });
    else components.push({ component, direction: "INPUT", amount });
  }
  const taxTotal = money([...byComponent.values()].reduce((sum, a) => sum + a, 0));
  const taxable = money(subtotal - discount);
  return {
    regime: "IN",
    packVersion: GST_PACK_VERSION,
    subtotal,
    discount,
    taxable,
    taxTotal,
    total: kind === "REVERSE" ? taxable : money(taxable + taxTotal),
    kind,
    lines,
    components,
  };
}
