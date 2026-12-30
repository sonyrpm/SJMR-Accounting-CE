/**
 * How a company shows its currency mark. The stored amounts and the currency code do not change.
 * Screens use "screen". Report detail rows use "detail". Report totals use "total".
 */
import { parseMark } from "./currency-mark.ts";

export type MoneyRole = "screen" | "detail" | "total";

export type CurrencyDisplay = {
  showSymbols: boolean;
  totalsOnly: boolean;
  scalePct: number;
  symbol: string;
  currency: string;
};

const DEFAULTS: CurrencyDisplay = {
  showSymbols: true,
  totalsOnly: false,
  scalePct: 90,
  symbol: "",
  currency: "",
};

let current: CurrencyDisplay = { ...DEFAULTS };

export function clampSymbolScale(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 50 || n > 200) return 90;
  return n;
}

export function setCurrencyDisplay(input: Partial<CurrencyDisplay> | null | undefined): void {
  if (!input) {
    current = { ...DEFAULTS };
    return;
  }
  current = {
    showSymbols: input.showSymbols !== false,
    totalsOnly: input.totalsOnly === true,
    scalePct: clampSymbolScale(input.scalePct ?? 90),
    symbol: String(input.symbol ?? ""),
    currency: String(input.currency ?? ""),
  };
}

export function currencyDisplay(): CurrencyDisplay {
  return current;
}

/** True when this amount should show the mark. */
export function symbolVisible(role: MoneyRole, display: CurrencyDisplay = current): boolean {
  if (!display.showSymbols) return false;
  if (role === "detail" && display.totalsOnly) return false;
  return true;
}

/** The new Emirati dirham sign, Unicode U+20C3. Same mark as the dirham image. */
export const DIRHAM_SIGN = "\u20C3";

/** Text in front of an amount. The dirham image is written as the new dirham sign. A rupee image is written as ₹. Other image marks are drawn by the screen. */
export function moneyText(amountText: string, mark: string, role: MoneyRole, display: CurrencyDisplay = current): string {
  if (!symbolVisible(role, display)) return amountText;
  const parsed = parseMark(mark);
  if (parsed.kind === "text") return `${parsed.text} ${amountText}`;
  if (parsed.kind === "image" && /dirham\.svg$/i.test(mark)) return `${DIRHAM_SIGN} ${amountText}`;
  if (parsed.kind === "image" && /rupee\.svg$/i.test(mark)) return `₹ ${amountText}`;
  return amountText;
}
