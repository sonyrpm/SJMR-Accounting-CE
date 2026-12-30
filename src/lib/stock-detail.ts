// Fix 446: Stock Detail report (per item: opening, in, purchase amount, out, sale amount, closing)
// and Fix 447: Item report by party (per customer / vendor and item: quantity and amount sold and bought).
// Pure builders, display only. Quantities come from stock movements; amounts are the document lines without tax.
// Fix 476: sales returns (credit note item lines) are netted from the sales, as the VAT report nets credit notes: Stock Detail's
// sale amount is net of returned lines (the returned quantity already comes back in "Qty in" as a stock movement), and Item
// Report by Party's sold quantity and amount are net of what that customer returned.
import { money, money4 } from "./money.ts";

export type DetailItem = { id: string; code: string; name: string; unit: string };
export type DetailMove = { itemId: string; date: string; type: string; quantity: number };
export type DetailLine = { itemId: string; date: string; quantity: number; amount: number; partyId?: string; partyName?: string };

/** Fix 751: lines grouped by item once, each group in its original order (the sums add in the same order as before). */
function groupLines<T extends { itemId: string }>(list: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of list) {
    const bucket = out.get(row.itemId);
    if (bucket) bucket.push(row);
    else out.set(row.itemId, [row]);
  }
  return out;
}

export function buildStockDetail(items: DetailItem[], moves: DetailMove[], sales: DetailLine[], purchases: DetailLine[], from: string, to: string, returns: DetailLine[] = []): string[][] {
  const rows: string[][] = [];
  const movesBy = groupLines(moves);
  const salesBy = groupLines(sales);
  const purchasesBy = groupLines(purchases);
  const returnsBy = groupLines(returns);
  const none: never[] = [];
  for (const item of items) {
    let opening = 0;
    let qtyIn = 0;
    let qtyOut = 0;
    for (const m of movesBy.get(item.id) || none) {
      const day = m.date.slice(0, 10);
      if (day > to) continue;
      const q = m.type === "IN" ? m.quantity : -m.quantity;
      if (day < from) opening += q;
      else if (q >= 0) qtyIn += q;
      else qtyOut -= q;
    }
    const inRange = (l: DetailLine) => l.date.slice(0, 10) >= from && l.date.slice(0, 10) <= to;
    const buy = money((purchasesBy.get(item.id) || none).filter(inRange).reduce((s, l) => s + l.amount, 0));
    const sell = money((salesBy.get(item.id) || none).filter(inRange).reduce((s, l) => s + l.amount, 0) - (returnsBy.get(item.id) || none).filter(inRange).reduce((s, l) => s + l.amount, 0));
    const closing = money4(opening + qtyIn - qtyOut);
    if (!opening && !qtyIn && !qtyOut && !buy && !sell) continue;
    rows.push([item.code, item.name, item.unit, String(money4(opening)), String(money4(qtyIn)), buy.toFixed(2), String(money4(qtyOut)), sell.toFixed(2), String(closing)]);
  }
  return rows;
}

export const STOCK_DETAIL_HEADERS = ["Code", "Item", "Unit", "Opening qty", "Qty in", "Purchase amount", "Qty out", "Sale amount", "Closing qty"];
export const ITEM_PARTY_HEADERS = ["Party", "Type", "Code", "Item", "Sold qty", "Sale amount", "Purchased qty", "Purchase amount"];

/** One row per party and item in the period. itemId (optional) limits it to one item. */
export function buildItemByParty(items: DetailItem[], sales: DetailLine[], purchases: DetailLine[], from: string, to: string, itemId = "", returns: DetailLine[] = []): string[][] {
  const byId = new Map(items.map((i) => [i.id, i]));
  type Acc = { party: string; type: string; item: DetailItem; soldQ: number; soldA: number; boughtQ: number; boughtA: number };
  const acc = new Map<string, Acc>();
  const add = (l: DetailLine, side: "sale" | "return" | "purchase") => {
    const day = l.date.slice(0, 10);
    if (day < from || day > to || (itemId && l.itemId !== itemId)) return;
    const item = byId.get(l.itemId);
    if (!item) return;
    const type = side === "purchase" ? "Vendor" : "Customer";
    const key = `${type}|${l.partyId || l.partyName || ""}|${l.itemId}`;
    const row = acc.get(key) || { party: l.partyName || "(no name)", type, item, soldQ: 0, soldA: 0, boughtQ: 0, boughtA: 0 };
    if (side === "sale") { row.soldQ += l.quantity; row.soldA += l.amount; }
    else if (side === "return") { row.soldQ -= l.quantity; row.soldA -= l.amount; }
    else { row.boughtQ += l.quantity; row.boughtA += l.amount; }
    acc.set(key, row);
  };
  for (const l of sales) add(l, "sale");
  for (const l of returns) add(l, "return");
  for (const l of purchases) add(l, "purchase");
  return [...acc.values()]
    .sort((a, b) => a.party.localeCompare(b.party) || a.type.localeCompare(b.type) || a.item.code.localeCompare(b.item.code))
    .map((r) => [r.party, r.type, r.item.code, r.item.name,
      money4(r.soldQ) ? String(money4(r.soldQ)) : "", money(r.soldA) ? money(r.soldA).toFixed(2) : "",
      r.boughtQ ? String(money4(r.boughtQ)) : "", r.boughtA ? money(r.boughtA).toFixed(2) : ""]);
}
