/**
 * Auditor "Fix opening balance" for a Party balance review finding (stored party balance differs from its tagged live journals).
 * Plain rules, no database: the server action (server/party-balance-fix.ts) applies them.
 */
import { money, moneyHalfUnit } from "./money.ts";

export type PartySide = "customer" | "supplier";
export type PartyFixAction = "post" | "clear";
export const OPENING_EQUITY_CODE = "9004";
export const AR_CODE = "2000";
export const AP_CODE = "5000";

export type PartyFixLine = { code: string; debit: number; credit: number; partyType?: PartySide; partyId?: string; partyName?: string; narration: string };

/** The amount rounded to the currency decimals; refuses blank, non-numeric or zero amounts. */
export function fixAmount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n)) throw new Error("Enter a valid amount.");
  const rounded = money(n);
  if (Math.abs(rounded) < moneyHalfUnit()) throw new Error("The amount cannot be zero. Nothing was changed.");
  return rounded;
}

/**
 * The opening balance journal that moves the party's tagged journal balance by `amount` (stored minus tagged by default).
 * Customer: Dr Accounts Receivable (tagged) / Cr Opening Balance Equity. Vendor: Dr Opening Balance Equity / Cr Accounts Payable (tagged).
 * A negative amount reverses both sides.
 */
export function openingBalanceLines(side: PartySide, party: { id: string; name: string }, amount: number): PartyFixLine[] {
  const a = Math.abs(amount), up = amount > 0;
  const narration = `Opening balance - ${party.name}`;
  const partyLine = (debit: number, credit: number): PartyFixLine => ({ code: side === "customer" ? AR_CODE : AP_CODE, debit, credit, partyType: side, partyId: party.id, partyName: party.name, narration });
  const equity = (debit: number, credit: number): PartyFixLine => ({ code: OPENING_EQUITY_CODE, debit, credit, narration });
  // Customer tagged balance = debit - credit; vendor tagged balance = credit - debit.
  const partyDebit = side === "customer" ? up : !up;
  return partyDebit ? [partyLine(a, 0), equity(0, a)] : [equity(a, 0), partyLine(0, a)];
}

/** Tagged live balance change a set of lines makes for the party (same sign rule as the auditor). */
export function taggedChange(side: PartySide, lines: PartyFixLine[]): number {
  return money(lines.filter((l) => l.partyType === side).reduce((s, l) => s + (side === "customer" ? 1 : -1) * (l.debit - l.credit), 0));
}

export function validDate(v: unknown): string {
  const s = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new Error("Choose a valid date.");
  return s;
}

/**
 * Posting an opening journal is refused when the party's live journal balance (tagged lines plus document journals attributed
 * through their source document, the same rule as the auditor) already equals the stored balance: the books already agree.
 */
export function openingJournalAllowed(stored: number, journal: number): boolean {
  return Math.abs(money(stored - journal)) >= moneyHalfUnit();
}
export const OPENING_ALREADY_MATCHES = "The document journals already match the stored balance. No opening balance journal is needed. Nothing was changed.";
