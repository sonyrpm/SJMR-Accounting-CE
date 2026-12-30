/** Fix 120: the note shown after an invoice is saved when stock was sold that was not on hand. */
export function provisionalNote(list: Array<{ name: string; qty: number }> | undefined): string {
  const rows = (list || []).filter((row) => row && row.name && row.qty > 0);
  if (!rows.length) return "";
  const text = rows.map((row) => `${row.name} (${Number(row.qty.toFixed(4))})`).join(", ");
  return ` Note: no stock was on hand for ${text}. Their cost of sales is provisional and is corrected automatically, with a posted adjustment, when the stock is received.`;
}

// A new invoice is saved and then shown again on its own page, which is a fresh screen: the note is handed over here.
let held: { id: string; text: string; at: number } | null = null;
export function holdSaveNote(id: string, text: string, now = Date.now()): void {
  held = text ? { id, text, at: now } : null;
}
export function takeSaveNote(id: string | undefined, now = Date.now()): string {
  if (!id || !held || held.id !== id || now - held.at > 15000) return "";
  return held.text;
}
