/**
 * Fix 270. While Settings > E-invoicing is on, every line of a tax invoice must be an item from the list: a hand-typed
 * line (no item picked) has no item type and no service code, so the e-invoice file for it has no item type (BTAE-13). (ibr-185-ae, the service code rule, is removed in PINT AE 1.0.5: Fix 478.)
 * With the switch off nothing here is used and invoices behave as before. Pure: no database, no screen.
 */

export type LineLike = { itemId?: string | null; description?: string | null };

/** The 1-based numbers of the lines that have text but no item. A line with no text is an empty line and is not counted. */
export function typedLineNumbers(lines: LineLike[]): number[] {
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (!String(line.description ?? "").trim()) return;
    if (!line.itemId) out.push(i + 1);
  });
  return out;
}

/** The refusal text for the lines named, or "" when every line is an item. */
export function typedLinesMessage(lines: LineLike[], reason: "einvoice" | "setting" = "einvoice"): string {
  const nums = typedLineNumbers(lines);
  if (!nums.length) return "";
  const shown = nums.slice(0, 5).map((n) => {
    const text = String(lines[n - 1]?.description ?? "").trim();
    return `line ${n} ("${text.length > 30 ? `${text.slice(0, 30)}...` : text}")`;
  });
  const more = nums.length > 5 ? ` and ${nums.length - 5} more` : "";
  if (reason === "setting") return `Typed lines are switched off (Settings > Sales & purchases > Allow typed lines), so every line of a tax invoice must be an item chosen from the list: ${shown.join(", ")}${more} has no item. Choose an item, or add it as a new item or service item.`;
  return `E-invoicing is on, so every line of a tax invoice must be an item chosen from the list. Hand-typed lines are not allowed: ${shown.join(", ")}${more} has no item. Choose an item, or add a service item (Items) with a service code. For job work use a service item and write the details in the line's Extra description.`;
}

/** The service code of an item (UAE e-invoice, BTAE-17): 1 to 20 letters, digits, space, dot, dash, slash or underscore. */
export function serviceCodeProblem(value: unknown): string {
  const code = String(value ?? "").trim();
  if (!code) return "";
  if (code.length > 20 || !/^[A-Za-z0-9 ._/-]+$/.test(code)) return "The service code can have up to 20 letters, digits, spaces, dots, dashes or slashes.";
  return "";
}
