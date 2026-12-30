export const VAT_RATE = 0.05;

export function num(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

function roundHalfAway(v: unknown, factor: number): number {
  const n = num(v);
  const sign = n < 0 ? -1 : 1;
  const scaled = Number((Math.abs(n) * factor).toFixed(6));
  return (sign * Math.round(scaled)) / factor;
}

/**
 * Decimals of the open company's currency (0, 2 or 3). Set when the company's books are opened (tax/active.ts);
 * 2 until then, which is what every existing company uses, so nothing changes for them.
 */
let activeDecimals = 2;

export function setMoneyDecimals(decimals: unknown): void {
  const empty = decimals === null || decimals === undefined || decimals === "";
  const n = Number(decimals);
  activeDecimals = !empty && (n === 0 || n === 3) ? n : 2;
}

export function moneyDecimals(): number {
  return activeDecimals;
}

/** Half of the smallest currency unit: 0.005 for 2 decimals. Amounts below it are zero. */
export function moneyHalfUnit(): number {
  return 0.5 / 10 ** activeDecimals;
}

export function money(v: unknown): number {
  return roundHalfAway(v, 10 ** activeDecimals);
}

/** Explicit precision for an exact reversal of an older posted journal; never changes company settings. */
export function historicalMoney(v: unknown, decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) throw new Error("Invalid historical precision");
  return roundHalfAway(v, 10 ** decimals);
}

/** Unit prices and rates: two more decimals than the currency. */
export function money4(v: unknown): number {
  return roundHalfAway(v, 10 ** (activeDecimals + 2));
}

export function boundedNoteVat(amount: unknown, vatAmount: unknown, linkedKind = ""): number {
  const kind = String(linkedKind || "").toUpperCase();
  const total = money(amount);
  const vat = kind === "ZERO" || kind === "EXEMPT" ? 0 : money(vatAmount);
  if (vat < 0 || vat > total) throw new Error("VAT amount is not valid");
  return vat;
}

export function exclVat(unitIncl: unknown): number {
  return money4(num(unitIncl) / (1 + VAT_RATE));
}

export function lineAmount(qty: unknown, unit: unknown, includesVat?: boolean, rate = VAT_RATE): {
  unit: number;
  amount: number;
  vatAmount: number;
} {
  let unitN = num(unit);
  if (includesVat) unitN = money4(num(unitN) / (1 + rate));
  const amount = money(num(qty) * unitN);
  const vatAmount = money(amount * rate);
  return { unit: unitN, amount, vatAmount };
}

export function docTotals(
  lines: Array<{ amount: number }>,
  discount: unknown,
  kind: string = "STANDARD",
  role: "sale" | "purchase" = "sale",
  rate = VAT_RATE,
): { subtotal: number; vatAmount: number; totalAmount: number } {
  const subtotal = money(lines.reduce((s, l) => s + num(l.amount), 0));
  const after = money(subtotal - num(discount));
  const k = String(kind || "STANDARD").toUpperCase();
  const vatAmount =
    k === "ZERO" || k === "EXEMPT" || (k === "REVERSE" && role === "sale") ? 0 : money(after * rate);
  const payable =
    role === "purchase" && (k === "REVERSE" || k === "ZERO" || k === "EXEMPT") ? after : money(after + vatAmount);
  return { subtotal, vatAmount, totalAmount: payable };
}

export function statusFromBalance(total: number, paid: number, credited = 0): "PAID" | "PARTIALLY_PAID" | "ISSUED" {
  const bal = money(total - paid - credited);
  // 2 decimals keep the old 0.001 rule; 0 or 3 decimals use half of the smallest unit.
  const tolerance = activeDecimals === 2 ? 0.001 : moneyHalfUnit();
  if (bal <= tolerance) return "PAID";
  if (paid > tolerance || credited > tolerance) return "PARTIALLY_PAID";
  return "ISSUED";
}

/** Allocate a non-negative amount by weights, retaining every minor unit and zero-weight shares. */
export function allocateMoney(total: number, weights: number[]): number[] {
  const scale = 10 ** moneyDecimals();
  const units = Math.round(money(total) * scale);
  const sum = weights.reduce((n, weight) => n + weight, 0);
  if (!Number.isFinite(total) || total < 0 || !Number.isSafeInteger(units) || units < 0 || !Number.isFinite(sum) || sum <= 0 || weights.some(weight => !Number.isFinite(weight) || weight < 0)) {
    throw new Error("Cannot allocate this amount or its cost weights");
  }
  let cumulative = 0, allocated = 0;
  return weights.map(weight => {
    cumulative += weight;
    const boundary = Math.round(units * (cumulative / sum));
    const share = boundary - allocated;
    if (share < 0 || boundary > units) throw new Error("Cost allocation exceeds the original amount");
    allocated = boundary;
    return money(share / scale);
  });
}
