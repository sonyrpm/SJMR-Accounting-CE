/** A printable source reference; quotation date is deliberately not the conversion date. */
export function quotationReference(extra: string | null | undefined, number: string, date: string) {
  const text = String(extra || "");
  if (!number || !/^\d{4}-\d{2}-\d{2}/.test(date)) return text;
  const [y, m, d] = date.slice(0, 10).split("-");
  const reference = `Against quotation ${number} dated ${d}/${m}/${y}`;
  return text.includes(reference) ? text : [text, reference].filter(Boolean).join("\n");
}

/** Link a described source line without replacing its agreed commercial fields. */
export function linkedSourceLine(
  line: { description: string; extraDesc?: string; unitCode?: string; unitFactor?: number | null },
  item: {
    id: string;
    name: string;
    sales_description?: string | null;
    unit?: string;
    secondary_unit?: string | null;
    secondary_factor?: number | null;
  },
) {
  const sourceUnit = String(line.unitCode || "")
    .trim()
    .toUpperCase();
  const base = String(item.unit || "")
    .trim()
    .toUpperCase();
  if (!base) throw new Error("Choose an item with a stock unit before linking this source line.");
  const secondary = String(item.secondary_unit || "")
    .trim()
    .toUpperCase();
  const factor =
    !sourceUnit || sourceUnit === base
      ? 1
      : sourceUnit === secondary
        ? Number(item.secondary_factor)
        : 0;
  if (
    !factor ||
    !Number.isFinite(factor) ||
    (line.unitFactor != null && Math.abs(Number(line.unitFactor) - factor) > 0.000001)
  )
    throw new Error(
      "The selected item's unit is incompatible with this source line. Review the unit and quantity before linking.",
    );
  const name = String(item.sales_description || "").trim() || item.name;
  return {
    itemId: item.id,
    description: name,
    unitCode: sourceUnit || base,
    unitFactor: factor,
    extraDesc:
      line.description === name
        ? line.extraDesc
        : [line.description, line.extraDesc].filter(Boolean).join("\n"),
  };
}
