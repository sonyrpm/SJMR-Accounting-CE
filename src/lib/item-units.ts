import { cleanUnitCode } from "@/lib/item-catalog";
import { money } from "@/lib/money";

/** Quantities stay at 6 decimal places. Money stays on money(). */
export function qtyOf(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1e6) / 1e6;
}

export function trimQty(value: number): string {
  const qty = qtyOf(value);
  if (Number.isInteger(qty)) return String(qty);
  return String(qty);
}

export type ActiveUnit = { unit: string; factor: number; isBase?: boolean };

export type FactorChoice =
  | { ok: true; unit: string; factor: number }
  | { ok: false; error: string };

/** One selected unit into base-unit quantity. The client factor is never trusted here. */
export function chooseFactor(input: {
  requestedUnit: string;
  baseUnit: string;
  savedUnit?: string | null;
  /** Null with a matching saved unit means the old line had no snapshot, so the factor is 1. */
  savedFactor?: number | null;
  hasSaved?: boolean;
  active: ActiveUnit[];
}): FactorChoice {
  const base = cleanUnitCode(input.baseUnit);
  const requested = cleanUnitCode(input.requestedUnit);
  const savedUnit = cleanUnitCode(input.savedUnit || "");
  const active = input.active
    .map((row) => ({ unit: cleanUnitCode(row.unit), factor: Number(row.factor), isBase: Boolean(row.isBase) }))
    .filter((row) => row.unit && row.factor > 0);

  if (!requested) {
    if (input.hasSaved && savedUnit) {
      const factor = input.savedFactor != null && input.savedFactor > 0 ? input.savedFactor : 1;
      return { ok: true, unit: savedUnit, factor };
    }
    return { ok: true, unit: base, factor: 1 };
  }

  if (input.hasSaved && savedUnit && requested === savedUnit) {
    const factor = input.savedFactor != null && input.savedFactor > 0 ? input.savedFactor : 1;
    return { ok: true, unit: requested, factor };
  }

  if (base && requested === base) return { ok: true, unit: requested, factor: 1 };

  const hit = active.find((row) => row.unit === requested);
  if (hit) return { ok: true, unit: requested, factor: hit.isBase ? 1 : hit.factor };
  return { ok: false, error: "That unit is not set up for this item" };
}

export function baseQuantity(entered: number, factor: number): number {
  if (!(factor > 0) || !Number.isFinite(entered)) return 0;
  return qtyOf(entered * factor);
}

/** Keep the same physical quantity and the same line amount when the unit changes. */
export function switchKeepingPhysical(
  enteredQty: number,
  rate: number,
  fromFactor: number,
  toFactor: number,
): { ok: true; quantity: number; unitPrice: number } | { ok: false; error: string } {
  if (!(fromFactor > 0) || !(toFactor > 0)) {
    return { ok: false, error: "Unit conversion must be greater than zero" };
  }
  const quantity = qtyOf((enteredQty * fromFactor) / toFactor);
  if (!(quantity > 0)) return { ok: false, error: "That quantity cannot be shown in the selected unit" };
  const unitPrice = qtyOf((rate * toFactor) / fromFactor);
  return { ok: true, quantity, unitPrice };
}

/** factor_to_base for the secondary unit. Either side of the relation may be the base unit. */
export function factorFromRelation(
  baseUnit: string,
  secondaryUnit: string,
  leftQty: number,
  leftUnit: string,
  rightQty: number,
  rightUnit: string,
): { ok: true; factor: number } | { ok: false; error: string } {
  const base = cleanUnitCode(baseUnit);
  const secondary = cleanUnitCode(secondaryUnit);
  const left = cleanUnitCode(leftUnit);
  const right = cleanUnitCode(rightUnit);
  if (!base || !secondary || base === secondary) return { ok: false, error: "Choose two different units" };
  if (!(leftQty > 0) || !(rightQty > 0) || !Number.isFinite(leftQty) || !Number.isFinite(rightQty)) {
    return { ok: false, error: "Conversion quantity must be greater than zero" };
  }
  const pair = new Set([left, right]);
  if (!pair.has(base) || !pair.has(secondary) || left === right) {
    return { ok: false, error: "The relation must use the base unit and the secondary unit" };
  }
  const factor = left === secondary ? qtyOf(rightQty / leftQty) : qtyOf(leftQty / rightQty);
  if (!(factor > 0)) return { ok: false, error: "Conversion quantity must be greater than zero" };
  return { ok: true, factor };
}

export function relationLabel(baseUnit: string, secondaryUnit: string, factorToBase: number): string {
  const base = cleanUnitCode(baseUnit);
  const secondary = cleanUnitCode(secondaryUnit);
  if (!base || !secondary || !(factorToBase > 0)) return "";
  if (factorToBase >= 1) return `1 ${secondary} = ${trimQty(factorToBase)} ${base}`;
  return `1 ${base} = ${trimQty(1 / factorToBase)} ${secondary}`;
}

/** Carton plus loose pieces only when one secondary unit is more than one base unit. */
export function packLabel(baseQty: number, baseUnit: string, secondaryUnit: string | null, factor: number): string | null {
  const secondary = cleanUnitCode(secondaryUnit || "");
  const base = cleanUnitCode(baseUnit);
  if (!secondary || !base || !(factor > 1)) return null;
  const qty = qtyOf(baseQty);
  const cartons = Math.trunc(qty / factor);
  const loose = qtyOf(qty - cartons * factor);
  if (cartons === 0 && loose === 0) return null;
  return `${trimQty(qty)} ${base} = ${cartons} ${secondary} + ${trimQty(loose)} ${base}`;
}

export type ItemUnitChoice = {
  unit?: string | null;
  secondary_unit?: string | null;
  secondary_factor?: number | null;
  default_sales_unit?: string | null;
  default_purchase_unit?: string | null;
  unit_price?: number;
  cost_price?: number;
  secondary_sales_price?: number | null;
  secondary_purchase_price?: number | null;
};

export function unitChoices(item: ItemUnitChoice | null | undefined): Array<{ code: string; factor: number }> {
  if (!item) return [];
  const base = cleanUnitCode(item.unit || "");
  if (!base) return [];
  const out = [{ code: base, factor: 1 }];
  const secondary = cleanUnitCode(item.secondary_unit || "");
  const factor = Number(item.secondary_factor);
  if (secondary && secondary !== base && factor > 0) out.push({ code: secondary, factor });
  return out;
}

export function defaultUnitFor(item: ItemUnitChoice, side: "sales" | "purchase"): { code: string; factor: number } {
  const choices = unitChoices(item);
  if (!choices.length) return { code: cleanUnitCode(item.unit || ""), factor: 1 };
  const prefer = cleanUnitCode(side === "sales" ? item.default_sales_unit || "" : item.default_purchase_unit || "");
  return choices.find((row) => row.code === prefer) || choices[0];
}

export function masterPriceForUnit(item: ItemUnitChoice, side: "sales" | "purchase", unit: string): number | null {
  const code = cleanUnitCode(unit);
  const base = cleanUnitCode(item.unit || "");
  const secondary = cleanUnitCode(item.secondary_unit || "");
  const basePrice = side === "sales" ? Number(item.unit_price || 0) : Number(item.cost_price || 0);
  if (!code || code === base) return basePrice;
  if (code !== secondary) return null;
  const explicit = side === "sales" ? item.secondary_sales_price : item.secondary_purchase_price;
  if (explicit != null && Number(explicit) > 0) return Number(explicit);
  const factor = Number(item.secondary_factor);
  if (!(factor > 0)) return null;
  return qtyOf(basePrice * factor);
}

/** Saved factor wins. A missing snapshot on the base unit is 1, not today's carton size. */
export function lineStockFactor(
  line: { unitCode?: string | null; unitFactor?: number | null },
  item: ItemUnitChoice | null | undefined,
): number {
  if (line.unitFactor != null && Number(line.unitFactor) > 0) return Number(line.unitFactor);
  if (!item) return 1;
  const code = cleanUnitCode(line.unitCode || "");
  const base = cleanUnitCode(item.unit || "");
  if (!code || code === base) return 1;
  const secondary = cleanUnitCode(item.secondary_unit || "");
  const factor = Number(item.secondary_factor);
  if (code === secondary && factor > 0) return factor;
  return 1;
}

/** An omitted unit is not a wipe of the saved label. Two different labels are a real change. */
export function unitsEquivalent(saved: unknown, next: unknown): boolean {
  const left = cleanUnitCode(String(saved || ""));
  const right = cleanUnitCode(String(next || ""));
  if (!left || !right) return true;
  return left === right;
}

export function returnSlice(input: {
  enteredQty: number;
  factor: number | null;
  baseQty: number | null;
  priorBase: number;
  unitPrice: number;
  wantedEntered: number | null;
  moneyRemain: number;
}): { entered: number; base: number; moneyUsed: number } {
  const factor = input.factor != null && input.factor > 0 ? input.factor : 1;
  const snapBase = input.baseQty != null && input.baseQty > 0 ? input.baseQty : qtyOf(input.enteredQty * factor);
  const remainBase = Math.max(0, qtyOf(snapBase - (Number(input.priorBase) || 0)));
  const remainEntered = factor > 0 ? qtyOf(remainBase / factor) : 0;
  let entered: number;
  if (input.wantedEntered != null) {
    entered = Math.min(remainEntered, Math.max(0, input.wantedEntered));
  } else {
    if (money(input.moneyRemain) <= 0 || input.unitPrice <= 0) return { entered: 0, base: 0, moneyUsed: 0 };
    entered = Math.min(remainEntered, input.moneyRemain / input.unitPrice);
  }
  if (entered < 0.0001) return { entered: 0, base: 0, moneyUsed: 0 };
  const base = qtyOf(entered * factor);
  return { entered: qtyOf(entered), base, moneyUsed: money(entered * input.unitPrice) };
}

export function unitKey(raw: string): string {
  const compact = String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact === "NOS" || compact === "NO" || compact === "PCS" || compact === "PC" || compact.startsWith("PIECE") || compact === "NUMBERS") return "PIECE";
  if (compact === "CTN" || compact.startsWith("CARTON") || compact === "CART") return "CARTON";
  if (compact === "CAN" || compact.startsWith("CANS")) return "CAN";
  if (compact === "KG" || compact === "KGS" || compact.startsWith("KILO")) return "KG";
  return cleanUnitCode(compact);
}

/** Source conversion_rate is how many secondary units are in one source base unit. */
export function cwvTargetConversion(
  baseUnit: string,
  secondaryUnit: string,
  conversionRate: number,
): { ok: true; targetBase: string; secondary: string; secondaryFactor: number; pieceNormalized: boolean } | { ok: false; error: string } {
  if (!(conversionRate > 0) || !Number.isFinite(conversionRate)) return { ok: false, error: "Conversion is missing" };
  const base = unitKey(baseUnit);
  const secondary = unitKey(secondaryUnit);
  if (!base || !secondary || base === secondary) return { ok: false, error: "Units are not a pair" };
  const pieceCarton = (base === "PIECE" && secondary === "CARTON") || (base === "CARTON" && secondary === "PIECE");
  if (pieceCarton) {
    const cartonsPerPiece = base === "CARTON" ? conversionRate : qtyOf(1 / conversionRate);
    if (!(cartonsPerPiece > 0)) return { ok: false, error: "Conversion is missing" };
    return { ok: true, targetBase: "NOS", secondary: "CTN", secondaryFactor: qtyOf(cartonsPerPiece), pieceNormalized: true };
  }
  return {
    ok: true,
    targetBase: cleanUnitCode(baseUnit) || base,
    secondary: cleanUnitCode(secondaryUnit) || secondary,
    secondaryFactor: qtyOf(1 / conversionRate),
    pieceNormalized: false,
  };
}

export function cwvLineFactor(input: {
  enteredUnit: string;
  targetBase: string;
  secondary: string | null;
  secondaryFactor: number;
}): number {
  const entered = unitKey(input.enteredUnit);
  const base = unitKey(input.targetBase);
  const secondary = input.secondary ? unitKey(input.secondary) : "";
  if (!entered || entered === base) return 1;
  if (secondary && entered === secondary && input.secondaryFactor > 0) return input.secondaryFactor;
  return 1;
}

