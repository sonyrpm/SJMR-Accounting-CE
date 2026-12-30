import { docTotals, money, moneyDecimals, num, moneyHalfUnit } from "./money.ts";
import { formatVatPercent } from "./tax-rates.ts";
import { standardTaxRatePct } from "./tax/accounts.ts";
import { lineVatChoice, packMeta } from "./tax/meta.ts";

export function vatOptionLabel(name: string, rate: number): string {
  return `${String(name || "").trim()} (${formatVatPercent(rate)})`;
}

/** A zero rate named Exempt is exempt. Any other zero rate is zero-rated. A positive rate is standard. */
export function kindForRate(name: string, rate: number): "STANDARD" | "ZERO" | "EXEMPT" {
  if (Math.abs(Number(rate)) < 0.0001 && /exempt/i.test(String(name || ""))) return "EXEMPT";
  if (Math.abs(Number(rate)) < 0.0001) return "ZERO";
  return "STANDARD";
}

/** Old documents that have no tax rate id still map to the seeded rows. Reverse charge is not a tax rate. */
export function legacyTaxRateId(vatKind: string | null | undefined): string | null {
  const kind = String(vatKind || "STANDARD").toUpperCase();
  if (kind === "EXEMPT") return "tax-exempt";
  if (kind === "ZERO") return "tax-zero";
  if (kind === "REVERSE") return null;
  return "tax-vat5";
}

/** VAT inside an amount that already includes VAT. A 5% amount stays on the old 5/105 split. */
export function inclusiveVatPortion(amount: unknown, percent: unknown): number {
  const amt = num(amount);
  const rate = num(percent);
  if (rate <= 0) return 0;
  if (Math.abs(rate - 5) < 0.001) return money((amt * 5) / 105);
  return money((amt * rate) / (100 + rate));
}

/** Rate used to split an old document. Zero, exempt and reverse charge add no VAT to the customer total. */
export function documentRatePercent(kind: string | null | undefined, stored: number | null | undefined): number {
  const k = String(kind || "STANDARD").toUpperCase();
  if (k === "ZERO" || k === "EXEMPT" || k === "REVERSE") return 0;
  if (stored == null || !Number.isFinite(Number(stored))) return standardTaxRatePct();
  return Number(stored);
}

/** Kind and stored percent when a proforma becomes an invoice. A positive VAT amount stays standard. */
export function proformaInvoiceVat(
  header: { vat_amount?: unknown; vat_rate_pct?: unknown; tax_rate_id?: unknown },
  rate: { name?: unknown; rate?: unknown } | null,
): { kind: "STANDARD" | "ZERO" | "EXEMPT"; storedPct: number } {
  const vatAmount = num(header.vat_amount);
  const taxId = header.tax_rate_id ? String(header.tax_rate_id) : "";
  const kind = vatAmount > moneyHalfUnit() ? "STANDARD" : !taxId ? "ZERO" : kindForRate(String(rate?.name || ""), num(rate?.rate));
  const empty = header.vat_rate_pct == null || header.vat_rate_pct === "";
  const storedPct = !empty ? num(header.vat_rate_pct) : rate ? num(rate.rate) : vatAmount > 0 ? standardTaxRatePct() : 0;
  return { kind, storedPct };
}

/** One group of lines that share a tax rate: the summed taxable amount (after its discount share) and the VAT on it. */
export type VatRateGroup = { rate: number; indices: number[]; taxable: number; vat: number };

/**
 * Mixed-rate documents: the lines of each rate are added up and the rate is applied once to that sum, rounded half up,
 * the way the tax return and Zoho Books work it out. The discount is shared over the rates in proportion to their lines
 * (the last rate takes the remainder, so the shares add up to the discount).
 */
export function vatByRate(lines: Array<{ amount: number; rate: number }>, discount: unknown): VatRateGroup[] {
  const groups: VatRateGroup[] = [];
  lines.forEach((line, index) => {
    const rate = Number(line.rate) || 0;
    const hit = groups.find((g) => Math.abs(g.rate - rate) < 0.0000001);
    if (hit) hit.indices.push(index);
    else groups.push({ rate, indices: [index], taxable: 0, vat: 0 });
  });
  const disc = money(discount);
  const base = lines.reduce((sum, line) => sum + num(line.amount), 0);
  let left = disc;
  groups.forEach((group, at) => {
    const amount = money(group.indices.reduce((sum, i) => sum + num(lines[i].amount), 0));
    const share = at === groups.length - 1 ? left : base ? money((disc * amount) / base) : 0;
    left = money(left - share);
    group.taxable = money(amount - share);
    group.vat = money(group.taxable * group.rate);
  });
  return groups;
}

/**
 * Fix 408 / Fix 409 / Fix 481: true when the open company's tax pack supports per-line VAT (pack meta lineVat, UAE) AND
 * the Developer switch "UAE item line VAT rounding" is explicitly turned On. Not set (null) or Off = per rate on the summed
 * lines (MoF e-invoicing guidelines v2.1 §12.2 item 5 / Zoho's rule).
 */
export function lineVatOn(): boolean {
  try {
    return packMeta("").lineVat === true && lineVatChoice() === true;
  } catch {
    return false;
  }
}

/** One line of a per-line VAT document: its share of the document discount, the amount VAT is charged on, and its VAT. */
export type VatByLine = { discountShare: number; taxable: number; vat: number };

/** Shares `target` (minor units) over the weights, largest remainder; equal remainders go to the earlier line. */
function shareUnits(weights: number[], target: number): number[] {
  const out = weights.map(() => 0);
  if (!target || !weights.length) return out;
  const w = weights.some((value) => value < 0) ? weights.map((value) => Math.abs(value)) : weights;
  const total = w.reduce((sum, value) => sum + value, 0);
  if (!total) {
    out[out.length - 1] = target;
    return out;
  }
  const sign = target < 0 ? -1 : 1;
  const want = Math.abs(target);
  const exact = w.map((value) => (want * value) / total);
  const floors = exact.map((value) => Math.floor(value + 1e-8));
  let left = want - floors.reduce((sum, value) => sum + value, 0);
  const order = exact.map((_, i) => i).sort((a, b) => {
    const diff = (exact[b] - floors[b]) - (exact[a] - floors[a]);
    return Math.abs(diff) > 1e-9 ? diff : a - b;
  });
  for (let step = 0; left > 0 && order.length; step += 1, left -= 1) floors[order[step % order.length]] += 1;
  return floors.map((value) => value * sign);
}

/**
 * Fix 408 - per-line VAT (UAE tax invoice rule). The document discount is shared over the lines first, in proportion to
 * their amounts (largest remainder in the currency's smallest unit, so the shares add up to the discount exactly); then
 * each line's VAT = its amount after that share x its rate, rounded half up to the currency's decimals. The document VAT
 * is the sum of the line VATs.
 */
export function vatByLine(lines: Array<{ amount: number; rate: number }>, discount: unknown): VatByLine[] {
  const scale = 10 ** moneyDecimals();
  const units = lines.map((line) => Math.round(money(line.amount) * scale));
  const shares = shareUnits(units, Math.round(money(discount) * scale));
  return lines.map((line, i) => {
    const taxable = money((units[i] - shares[i]) / scale);
    return { discountShare: money(shares[i] / scale), taxable, vat: money(taxable * (Number(line.rate) || 0)) };
  });
}

/**
 * Per-line packs (Fix 408, UAE): document VAT = sum of the per-line VATs (vatByLine), for one rate or mixed rates.
 * Other packs: one rate uses the existing document total; mixed lines are grouped by rate (vatByRate, Fix 403).
 * Reverse charge on a sale still adds no VAT to the customer total; on a purchase the VAT is worked out but not payable.
 */
export function documentVat(
  lines: Array<{ amount: number; rate: number }>,
  discount: unknown,
  kind: string,
  role: "sale" | "purchase",
  opts?: { lineVat?: boolean },
): { subtotal: number; vatAmount: number; totalAmount: number } {
  const subtotal = money(lines.reduce((sum, line) => sum + num(line.amount), 0));
  const k = String(kind || "STANDARD").toUpperCase();
  const disc = money(discount);
  const after = money(subtotal - disc);
  if (opts?.lineVat ?? lineVatOn()) {
    if (k === "ZERO" || k === "EXEMPT" || (k === "REVERSE" && role === "sale")) return { subtotal, vatAmount: 0, totalAmount: after };
    const vatAmount = money(vatByLine(lines, disc).reduce((sum, line) => sum + line.vat, 0));
    return { subtotal, vatAmount, totalAmount: role === "purchase" && k === "REVERSE" ? after : money(after + vatAmount) };
  }
  const first = lines.length ? Number(lines[0].rate) : 0.05;
  const uniform = lines.every((line) => Math.abs(Number(line.rate) - first) < 0.0000001);
  if (uniform) return docTotals(lines, discount, kind, role, first);
  if (k === "REVERSE" && role === "sale") return { subtotal, vatAmount: 0, totalAmount: after };
  const vatAmount = money(vatByRate(lines, disc).reduce((sum, group) => sum + group.vat, 0));
  const payable = role === "purchase" && k === "REVERSE" ? after : money(after + vatAmount);
  return { subtotal, vatAmount, totalAmount: payable };
}
