/**
 * Fix 640: what the document screens of a General company (any country) offer, read from its tax setup. Every other company gets the
 * answers it always had. Pure: no server calls.
 */
import { activeRegime, generalTax } from "./tax/meta.ts";

/** Reverse charge on a purchase bill or order: always for UAE / India, for a General company only when its setup allows it. */
export function reverseChargeOffered(regime: string = activeRegime()): boolean {
  return regime !== "GEN" || (generalTax().taxOn && generalTax().reverseCharge);
}

/** A General company whose setup says input tax is chosen per bill: the bill shows "Input tax recoverable: Yes / No". */
export function genInputChoice(regime: string = activeRegime()): boolean {
  return regime === "GEN" && generalTax().taxOn && generalTax().inputRecovery === "bill";
}

/**
 * Fix 956: the "incl." tick of a purchase order converts the typed price with the usual rate only, so it is not offered to a General
 * company that has levies on purchases (an order posts nothing; its price is typed before tax).
 */
export function orderInclOffered(regime: string = activeRegime()): boolean {
  return regime !== "GEN" || !generalTax().taxOn || !generalTax().extras.some((x) => x.scope !== "sales");
}

/** A General company whose prices include the tax: a new line starts with the "incl." tick on. */
export function genInclStart(regime: string = activeRegime()): { inclTick?: true } {
  return regime === "GEN" && generalTax().taxOn && generalTax().pricesIncl ? { inclTick: true } : {};
}
