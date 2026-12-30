import { formatAmount } from "./amount-format.ts";

/**
 * Fix 122: smart customer / vendor name lists.
 * On = the administrator switch (Settings > Admin settings) AND the user's own permission (Users > Smart name lists).
 */
export function partyListsOn(settings: { smart_party_lists?: boolean | null } | null | undefined, userAllowed: boolean): boolean {
  return userAllowed && settings?.smart_party_lists !== false;
}

/** The balance written beside a name: 1,234.00 (a credit balance keeps its minus sign). */
export function balanceText(balance: unknown): string {
  const n = Number(balance);
  if (!Number.isFinite(n)) return "";
  return formatAmount(Math.abs(n) < 0.0000001 ? 0 : n);
}

/** A name for a plain drop-down option: "CA134 · NAME (1,234.00)". Unchanged when the lists are off. */
export function labelWithBalance(label: string, balance: unknown, on: boolean): string {
  if (!on) return label;
  const text = balanceText(balance);
  return text ? `${label} (${text})` : label;
}
