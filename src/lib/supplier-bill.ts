/** User-facing purchase bill reference. Never substitutes the internal PUR number. */
export function supplierBillLabel(raw: unknown, style: "short" | "long" = "short") {
  const text = String(raw ?? "").trim();
  if (text) return text;
  return style === "long" ? "Supplier invoice not recorded" : "Not recorded";
}
