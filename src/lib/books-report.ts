/**
 * Fix 759: Day book, Cash and bank book, Receipts register, Payments register and Bank reconciliation check. Pure rules.
 * The server reads the posted vouchers, receipts and payments; this file adds the running balance, the totals by method and the
 * bank difference. Nothing is posted.
 */
import { money } from "@/lib/money";

export type BookLine = {
  date: string;
  entryNo: number;
  account: string;
  accountName: string;
  type: string;
  narration: string;
  debit: number;
  credit: number;
};

export type BookLineWithBalance = BookLine & { balance: number };

/** Lines in date order with the balance after each line, from the opening balance (debit increases). */
export function runningBalance(opening: number, lines: BookLine[]): { lines: BookLineWithBalance[]; closing: number; debit: number; credit: number } {
  let balance = money(opening);
  let debit = 0;
  let credit = 0;
  const out = lines.map((l) => {
    balance = money(balance + l.debit - l.credit);
    debit = money(debit + l.debit);
    credit = money(credit + l.credit);
    return { ...l, balance };
  });
  return { lines: out, closing: balance, debit, credit };
}

export type MethodTotal = { method: string; count: number; amount: number; discount: number };

export function totalsByMethod(rows: Array<{ method: string; amount: number; discount: number }>): MethodTotal[] {
  const map = new Map<string, MethodTotal>();
  for (const r of rows) {
    const key = r.method || "OTHER";
    const t = map.get(key) || { method: key, count: 0, amount: 0, discount: 0 };
    t.count += 1;
    t.amount = money(t.amount + r.amount);
    t.discount = money(t.discount + r.discount);
    map.set(key, t);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount || a.method.localeCompare(b.method));
}

export function methodWord(method: string): string {
  const m = String(method || "").toUpperCase();
  return m === "BANK_TRANSFER" ? "Bank transfer" : m === "CHEQUE" ? "Cheque" : m === "PDC" ? "Post-dated cheque" : m === "CASH" ? "Cash" : m === "CARD" ? "Card" : m.charAt(0) + m.slice(1).toLowerCase().replace(/_/g, " ");
}

export type BankRec = { book: number; statement: number | null; difference: number | null; side: "match" | "bank-higher" | "bank-lower" | "unknown" };

/** Statement balance less the book balance: what is left to explain (cheques not yet presented, deposits not yet credited, bank charges). */
export function bankReconciliation(book: number, statement: number | null): BankRec {
  const b = money(book);
  if (statement == null || !Number.isFinite(statement)) return { book: b, statement: null, difference: null, side: "unknown" };
  const d = money(statement - b);
  return { book: b, statement: money(statement), difference: d, side: Math.abs(d) <= 0.009 ? "match" : d > 0 ? "bank-higher" : "bank-lower" };
}

/** Fix 762: 'Dr Bank · Cr Accounts Receivable' for a voucher; '+ n more' when several accounts are on a side. */
export function dayAccounts(dr: string, drN: number, cr: string, crN: number): string {
  const side = (tag: string, name: string, n: number) => (name && n > 0 ? `${tag} ${name}${n > 1 ? ` + ${n - 1} more` : ""}` : "");
  return [side("Dr", dr, drN), side("Cr", cr, crN)].filter(Boolean).join(" · ");
}
