/** Fix 855: what the sales and purchase forms show about the chosen customer or vendor and the items of the lines. Pure rules; nothing here is saved or posted. */
import type { CreditRule } from "./credit-limit.ts";
import { money, money4, moneyHalfUnit } from "./money.ts";

export type PartyFacts = { balance: number; limit: number | null; overdue: number; overdueCount: number; oldestDays: number; /** Fix 863: the last receipt / payment, only for the Receipt and Payment screens */ last?: { amount: number; date: string } | null; /** Fix 934: customers only: the company's credit limit rule, and the cheques not cleared yet when they count */ rule?: CreditRule; cheques?: number };
export type LastPrice = { price: number; priceIncl: number | null; unit: string; factor: number; date: string };
export type ItemFacts = { /** "Service" / "Non-stock", or "" for an item with stock */ kind: string; stock: number; unit: string; last: LastPrice | null };
export type SaleFacts = { party: PartyFacts | null; items: Record<string, ItemFacts> };
export const NO_FACTS: SaleFacts = { party: null, items: {} };

/** `adds` = what this document will add to the balance when it is saved (0 for a paid, saved or not posted one). A limit of 0 or none = no limit. */
export function creditState(c: PartyFacts, adds: number): { limit: number; left: number; over: number } | null {
  if (!c.limit || c.limit <= 0) return null;
  const used = c.balance + (c.cheques || 0);
  const over = money(used + Math.max(0, adds) - c.limit);
  return { limit: c.limit, left: money(c.limit - used), over: over >= moneyHalfUnit() ? over : 0 };
}

/** How much the lines of this form ask of one item, in its stock unit, above what is there. */
export function shortOf(lines: ReadonlyArray<{ itemId?: string | null; quantity: number; unitFactor?: number | null }>, itemId: string, stock: number): number {
  const wanted = lines.reduce((n, l) => (l.itemId === itemId ? n + (Number(l.quantity) || 0) * (Number(l.unitFactor) > 0 ? Number(l.unitFactor) : 1) : n), 0);
  const short = Math.round((wanted - Math.max(0, stock)) * 1000) / 1000;
  return short > 0 ? short : 0;
}

/** The last price for the unit of this line: a price per carton becomes the price per piece of the same carton, and back. */
export function lastPriceFor(last: LastPrice, lineFactor: number | null | undefined, keepsGross: boolean): { price: number; incl: boolean } {
  const incl = keepsGross && last.priceIncl != null;
  const raw = incl ? Number(last.priceIncl) : last.price, to = Number(lineFactor) > 0 ? Number(lineFactor) : 1, from = last.factor > 0 ? last.factor : 1;
  return { price: from === to ? raw : money4((raw / from) * to), incl };
}

export const qtyText = (n: number) => String(Math.round(n * 1000) / 1000);
