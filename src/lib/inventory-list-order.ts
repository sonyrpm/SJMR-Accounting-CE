/** An item that can be sold from stock and still has some left. Services and non-stock items are not included. */
export function itemHasStock(item: { stock_qty?: unknown; item_kind?: unknown; is_service?: unknown }): boolean {
  const kind = String(item.item_kind || "");
  const tracked = kind !== "EXPENSE" && kind !== "SERVICE" && !item.is_service;
  return tracked && Number(item.stock_qty) > 0;
}

/** Default inventory order: items with stock first, highest quantity first. The rest follow by name. */
export function compareInventoryDefault(
  a: { id?: string; name?: string; stock_qty?: unknown; item_kind?: unknown; is_service?: unknown },
  b: { id?: string; name?: string; stock_qty?: unknown; item_kind?: unknown; is_service?: unknown },
): number {
  const aq = itemHasStock(a) ? Number(a.stock_qty) : Number.NEGATIVE_INFINITY;
  const bq = itemHasStock(b) ? Number(b.stock_qty) : Number.NEGATIVE_INFINITY;
  if (aq !== bq) return bq - aq;
  return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
}
