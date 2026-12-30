import { money } from "@/lib/money";
import { masterPriceForUnit, type ItemUnitChoice } from "@/lib/item-units";
import { cleanUnitCode } from "@/lib/item-catalog";

/** Fix 936: prices of a customer group. `pct` changes the normal selling price; an item can have its own price (for its main unit). */
export type PriceList = { id: string; name: string; pct: number; isActive: boolean };
export type CustomerPrices = { id: string; name: string; pct: number; prices: Record<string, number> };

export const LIST_NAME_MAX = 60;

/** -90 to 500 percent, two decimals. */
export function cleanPct(value: unknown): number {
  const n = Number(String(value ?? "").trim() || 0);
  if (!Number.isFinite(n) || n < -90 || n > 500) throw new Error("Enter a change between -90 and 500 percent.");
  return Math.round(n * 100) / 100;
}

/** An empty box means "no own price"; zero is a real price only when it is typed. */
export function cleanListPrice(value: unknown): number | null {
  const text = String(value ?? "").replace(/,/g, "").trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new Error("Enter a price of zero or more.");
  return Math.round(n * 10000) / 10000;
}

/** The price of this list for one unit of the item. Null = the list says nothing about it, so the normal price stays. */
export function listPriceFor(item: ItemUnitChoice & { id: string }, unit: string, list: Pick<CustomerPrices, "pct" | "prices"> | null): number | null {
  if (!list) return null;
  const own = list.prices[item.id], code = cleanUnitCode(unit), base = cleanUnitCode(item.unit || "");
  if (own !== undefined) {
    if (!code || !base || code === base) return own;
    const factor = Number(item.secondary_factor);
    return code === cleanUnitCode(item.secondary_unit || "") && factor > 0 ? money(own * factor) : null;
  }
  if (!list.pct) return null;
  const normal = masterPriceForUnit(item, "sales", unit);
  // an item without a selling price has no normal price to change: the price on the line stays
  return normal === null || normal <= 0 ? null : money(normal * (1 + list.pct / 100));
}

export const pctWords = (pct: number) => (!pct ? "Normal prices" : pct < 0 ? `${-pct}% below normal` : `${pct}% above normal`);
