/**
 * Fix 217: the "incl. VAT" tick in the Rate column. Ticking converts the typed price into the VAT-exclusive rate at once
 * (100 becomes 95.24 at 5%); unticking gives the VAT-inclusive price back (95.24 becomes 100.00). The line keeps the exact
 * rate (4 decimals) so qty x rate still adds up to the price the customer was quoted; the box shows it to 2 decimals.
 * Fix 411: with the per-company switch On (the default) the rate is kept to 2 decimals instead (see netFromGross).
 */
import { lineAmount, money, money4 } from "./money.ts";
import { inclRateOf } from "./incl-vat-split.ts";
import { packMeta } from "./tax/meta.ts";

/**
 * Fix 487: true for the VAT countries (every pack without tax components, so not India GST). On the sales document form
 * (invoice, proforma, quotation) the incl. VAT tick then KEEPS the typed rate: the Rate stays the price per unit including VAT
 * (it is stored as typed, unit_price_incl) and the net and VAT are worked out from the agreed gross by incl-vat-split.ts.
 * Ticking or unticking only changes what the number means; it is not converted. India GST and purchase orders keep Fix 217 / 411.
 */
export function inclKeepsGross(regime = ""): boolean {
  try {
    return !packMeta(regime).components;
  } catch {
    return true;
  }
}

/** Fix 487: a line is VAT-inclusive (keeps its gross) when its tick is on: the Rate column tick or the classic-layout tick. */
export function inclGrossLine(line: { inclTick?: boolean; priceIncludesVat?: boolean }): boolean {
  return Boolean(line.inclTick || line.priceIncludesVat);
}

/** Fix 487: a saved line with its rate incl. VAT opens with that rate in the Rate box and the tick on. */
export function openedInclLine<T extends { unitPrice: number; unitPriceIncl?: unknown }>(line: T): T & { inclTick?: boolean; inclDirty?: boolean } {
  const gross = inclRateOf(line.unitPriceIncl);
  return gross === null ? line : { ...line, unitPrice: gross, inclTick: true, inclDirty: false };
}

/** Fix 487: one VAT-inclusive line on its own (the screen's first figure; the document split shares the rounding). */
export function grossLineAmount(quantity: unknown, gross: unknown, fraction: number): { unit: number; amount: number; vatAmount: number } {
  const total = money(Number(quantity) * Number(gross));
  const amount = money(total / (1 + fraction));
  return { unit: Number(gross), amount, vatAmount: money(total - amount) };
}

/**
 * Fix 411: per-company switch settings.incl_vat_rate_2dp; null = not set = On.
 * On: the ticked line's rate is the VAT-inclusive price / (1 + VAT rate) rounded to 2 decimals (half up) and the amount
 * is rate x qty to 2 decimals, so the printed rate x qty is the amount. Any difference to the typed total is for the
 * existing Apply Round Off (never applied automatically). Off: the earlier exact 4-decimal rate (Fix 217).
 * Saved documents keep their stored rate and amount; the switch only acts when the tick converts a typed price.
 */
let inclRate2dpValue: boolean | null = null;

export function asInclRate2dp(value: unknown): boolean | null {
  if (value === false || value === "false" || value === "f" || value === 0) return false;
  if (value === true || value === "true" || value === "t" || value === 1) return true;
  return null;
}

export function setInclRate2dp(value: unknown): void {
  inclRate2dpValue = asInclRate2dp(value);
}

/** The stored choice: true / false / null (not set). */
export function inclRate2dpChoice(): boolean | null {
  return inclRate2dpValue;
}

export function inclRate2dpOn(): boolean {
  return inclRate2dpValue !== false;
}

export function netFromGross(gross: number, fraction: number): number {
  const net = Number(gross) / (1 + fraction);
  return inclRate2dpOn() ? money(net) : money4(net);
}

/**
 * A line's amount and VAT. A ticked line whose typed price is not converted yet (inclDirty) is converted with
 * netFromGross first; the older saved flag (priceIncludesVat) keeps its own 4-decimal rule.
 */
export function inclLineAmount(
  line: { quantity: unknown; unitPrice: unknown; priceIncludesVat?: boolean; inclDirty?: boolean; inclTick?: boolean },
  fraction: number,
  keepGross = false,
): { unit: number; amount: number; vatAmount: number } {
  if (keepGross && inclGrossLine(line)) return grossLineAmount(line.quantity, line.unitPrice, fraction);
  if (line.inclDirty && !line.priceIncludesVat) return lineAmount(line.quantity, netFromGross(Number(line.unitPrice), fraction), false, fraction);
  return lineAmount(line.quantity, line.unitPrice, Boolean(line.priceIncludesVat), fraction);
}

export function grossFromNet(net: number, fraction: number): number {
  return money(Number(net) * (1 + fraction));
}

/** What the Rate box shows: the converted rate to 2 decimals, or the number the person typed. */
export function rateShown(unitPrice: number, converted: boolean): number {
  return converted ? Number(Number(unitPrice).toFixed(2)) : unitPrice;
}

export type InclLine = { priceIncludesVat?: boolean; inclTick?: boolean; inclDirty?: boolean; unitPrice: number };

/** The line fields that change when the tick is switched, or null when the line keeps the older saved-flag behaviour. */
export function toggleIncl(line: InclLine, on: boolean, fraction: number, keepGross = false): Partial<InclLine> {
  if (keepGross) return { priceIncludesVat: false, inclTick: on, inclDirty: false };
  if (line.priceIncludesVat) return { priceIncludesVat: on };
  if (on) return { unitPrice: line.inclDirty || !line.inclTick ? netFromGross(line.unitPrice, fraction) : line.unitPrice, inclTick: true, inclDirty: false };
  if (line.inclTick && !line.inclDirty) return { unitPrice: grossFromNet(line.unitPrice, fraction), inclTick: false, inclDirty: false };
  return { inclTick: false, inclDirty: false };
}

/** After typing in the Rate box while the tick is on: the typed number is the VAT-inclusive price, converted when the box is left. */
export function commitIncl(line: InclLine, fraction: number, keepGross = false): Partial<InclLine> | null {
  if (!line.inclTick || !line.inclDirty) return null;
  if (keepGross) return { inclDirty: false }; // Fix 487: the typed rate incl. VAT is kept as typed
  return { unitPrice: netFromGross(line.unitPrice, fraction), inclDirty: false };
}
