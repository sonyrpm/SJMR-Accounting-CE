/**
 * Typed-line warning: on a tax invoice, a line typed by hand is saved as a description only: stock does not change and no cost is
 * posted. That is right for a real service, wrong when the user meant an inventory item. Only text that looks like an
 * existing stock item counts, so companies that type free descriptions (or keep no inventory) never see the warning.
 */
export type TypedLine = { description: string; itemId?: string | null };
export type StockItemRef = { name: string; code?: string | null; is_service?: boolean | null };

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export function looksLikeStockItem(text: string, items: StockItemRef[]): boolean {
  const desc = norm(text);
  if (!desc) return false;
  return items.some((item) => {
    if (item.is_service) return false;
    const name = norm(item.name);
    const code = norm(item.code);
    if (!name && !code) return false;
    if (name === desc || (code && code === desc)) return true;
    if (name.length >= 4 && desc.includes(name)) return true;
    return desc.length >= 4 && name.includes(desc);
  });
}

/** Typed (not picked) lines whose text looks like a stock item, in form order. */
export function typedLikeStockItems<T extends TypedLine>(lines: T[], items: StockItemRef[]): T[] {
  return lines.filter((line) => !line.itemId && String(line.description || "").trim() && looksLikeStockItem(line.description, items));
}

export function typedLineWarning(lines: TypedLine[]): string {
  const list = lines.map((line) => String(line.description || "").trim()).join(", ");
  return `These lines were typed and not picked from inventory: ${list}. Stock will not change and no cost will be posted. Save anyway?`;
}
