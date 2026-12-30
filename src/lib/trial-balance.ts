import { money, moneyHalfUnit } from "@/lib/money";

/** One account as the financial report gives it: `closing` is the balance on the account's own side (assets and expenses on the debit side). */
export type TrialSource = { code: string; name: string; type: string; closing: number };
export type TrialRow = { code: string; name: string; type: string; debit: number; credit: number };
export type TrialBalance = { rows: TrialRow[]; debit: number; credit: number; difference: number; balanced: boolean };

/**
 * Trial Balance (Fix 120): every account with a balance, on the debit or the credit side, as at the report date.
 * The two totals must be equal; a difference is shown, never hidden or corrected.
 */
export function buildTrialBalance(accounts: TrialSource[]): TrialBalance {
  const rows: TrialRow[] = [];
  for (const a of accounts) {
    const debitNature = a.type === "ASSET" || a.type === "EXPENSE";
    const net = money(debitNature ? a.closing : -a.closing);
    if (Math.abs(net) <= moneyHalfUnit() / 2) continue;
    rows.push({ code: a.code, name: a.name, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? money(-net) : 0 });
  }
  rows.sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }));
  const debit = money(rows.reduce((s, r) => s + r.debit, 0));
  const credit = money(rows.reduce((s, r) => s + r.credit, 0));
  const difference = money(debit - credit);
  return { rows, debit, credit, difference, balanced: Math.abs(difference) <= moneyHalfUnit() / 2 };
}
