export const TAX_TYPES = ["Other", "Percentage"] as const;
export type TaxType = (typeof TAX_TYPES)[number];

export type TaxRateDraft = {
  name: string;
  rate: number;
  type: TaxType;
};

export function formatVatPercent(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(Number(rate))) return "";
  const n = Math.round(Number(rate) * 100) / 100;
  const text = Math.abs(n - Math.round(n)) < 0.001 ? String(Math.round(n)) : String(n);
  return `${text}%`;
}

/** Historical seed ids stay tied to the VAT kind already stored on old documents. */
export function historicalVatKind(rateId: string): "STANDARD" | "EXEMPT" | "ZERO" | null {
  if (rateId === "tax-vat5") return "STANDARD";
  if (rateId === "tax-exempt") return "EXEMPT";
  if (rateId === "tax-zero") return "ZERO";
  return null;
}

export function taxDeleteMessage(used: number): string {
  return `This tax rate is used on ${used} documents. Deactivate it instead of deleting.`;
}

export function validateTaxRate(
  input: { name?: unknown; rate?: unknown; type?: unknown },
  existingNames: Array<{ id?: string; name: string }>,
  ignoreId?: string,
): { ok: true; value: TaxRateDraft } | { ok: false; reason: string } {
  const name = String(input.name || "").trim();
  if (!name) return { ok: false, reason: "Tax name is required" };
  if (name.length > 50) return { ok: false, reason: "Tax name must be 50 characters or less" };
  const dup = existingNames.find((row) => row.id !== ignoreId && row.name.trim().toLowerCase() === name.toLowerCase());
  if (dup) return { ok: false, reason: "A tax rate with this name already exists" };
  const raw = typeof input.rate === "number" ? input.rate : Number(String(input.rate ?? "").replace(/,/g, "").trim());
  if (!Number.isFinite(raw)) return { ok: false, reason: "Rate is required" };
  if (raw < 0 || raw > 100) return { ok: false, reason: "Rate must be from 0 to 100" };
  const rate = Math.round(raw * 100) / 100;
  if (Math.abs(raw - rate) > 0.00001) return { ok: false, reason: "Rate can have at most 2 decimal places" };
  const type = String(input.type || "Other").trim();
  if (!TAX_TYPES.includes(type as TaxType)) return { ok: false, reason: "Type must be Other or Percentage" };
  return { ok: true, value: { name, rate, type: type as TaxType } };
}
