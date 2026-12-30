import { money, VAT_RATE } from "@/lib/money";

export type VatKind = "STANDARD" | "ZERO" | "EXEMPT" | "REVERSE";
export type PayMethod = "CREDIT" | "CASH" | "BANK_TRANSFER" | "CARD" | "CHEQUE";
export type ChargeType = "STOCK" | "EXPENSE" | "ASSET";

export function asVatKind(v: unknown): VatKind {
  const s = String(v || "STANDARD").toUpperCase();
  if (s === "ZERO" || s === "EXEMPT" || s === "REVERSE") return s;
  return "STANDARD";
}

export function asPayMethod(v: unknown): PayMethod {
  const s = String(v || "CREDIT").toUpperCase().replace(/\s+/g, "_");
  if (s === "CASH") return "CASH";
  if (s === "BANK_TRANSFER" || s === "BANK" || s === "CARD") return s === "CARD" ? "CARD" : "BANK_TRANSFER";
  if (s === "CHEQUE" || s === "PDC") return "CHEQUE";
  return "CREDIT";
}

export function isImmediatePay(method?: string | null) {
  const m = asPayMethod(method);
  return m === "CASH" || m === "BANK_TRANSFER" || m === "CARD";
}

export function asChargeType(v: unknown): ChargeType {
  const s = String(v || "STOCK").toUpperCase();
  if (s === "EXPENSE" || s === "ASSET") return s;
  return "STOCK";
}

export function vatOn(taxable: number, kind: VatKind, role: "sale" | "purchase", rate = VAT_RATE) {
  if (kind === "ZERO" || kind === "EXEMPT") return 0;
  if (kind === "REVERSE" && role === "sale") return 0;
  return money(taxable * rate);
}

export function saleTotal(taxable: number, kind: VatKind, rate = VAT_RATE) {
  return money(taxable + vatOn(taxable, kind, "sale", rate));
}

export function purchaseApTotal(taxable: number, kind: VatKind, rate = VAT_RATE) {
  if (kind === "REVERSE" || kind === "ZERO" || kind === "EXEMPT") return money(taxable);
  return money(taxable + vatOn(taxable, kind, "purchase", rate));
}

export function docStatus(total: number, paid: number, credited = 0) {
  const bal = money(Math.max(0, total - paid - credited));
  if (bal <= 0.001) return "PAID" as const;
  if (paid > 0.001 || credited > 0.001) return "PARTIALLY_PAID" as const;
  return "ISSUED" as const;
}
