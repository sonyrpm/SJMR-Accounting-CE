/**
 * Fix 752: sub-accounts in the Ledger Report.
 * A control account such as Accounts Receivable or Accounts Payable is made of customers / vendors (the party tag of
 * each voucher line). The server gives the raw per-party sums; this file turns them into signed rows that add up to
 * the account, and groups ledger lines under each party. No database here.
 */
import { money } from "@/lib/money";

export type SubAccountMode = "off" | "summary" | "grouped";
export const SUB_ACCOUNT_MODES: Array<{ id: SubAccountMode; label: string }> = [
  { id: "off", label: "Off" },
  { id: "summary", label: "Summary by customer / vendor" },
  { id: "grouped", label: "Grouped lines" },
];

/** What the server reads per party: sums of the voucher lines of the account, before the period and inside it. */
export type RawPartySums = {
  partyId: string;
  side: "customer" | "supplier";
  name: string;
  openDebit: number;
  openCredit: number;
  debit: number;
  credit: number;
};

export type SubAccountRow = {
  key: string;
  partyId: string;
  side: "customer" | "supplier" | "";
  name: string;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
};

export const NO_SUB_ACCOUNT = "No sub-account";

/** Same side rule as the ledger: assets and expenses grow on the debit side, the rest on the credit side. */
export function debitPositive(type: string): boolean {
  return type === "ASSET" || type === "EXPENSE";
}

export function signedAmount(type: string, debit: number, credit: number): number {
  return debitPositive(type) ? debit - credit : credit - debit;
}

/**
 * Rows by party (sorted by name) and one row for what no party owns, so that the rows always add up to the account.
 * The account figures are the ones the ledger shows (opening, period debit, period credit).
 */
export function finishSubAccounts(
  type: string,
  parties: RawPartySums[],
  account: { opening: number; debit: number; credit: number },
): { rows: SubAccountRow[]; unassigned: SubAccountRow | null } {
  const rows: SubAccountRow[] = parties
    .map((p) => {
      const opening = money(signedAmount(type, p.openDebit, p.openCredit));
      const debit = money(p.debit);
      const credit = money(p.credit);
      return {
        key: `${p.side}:${p.partyId}`,
        partyId: p.partyId,
        side: p.side,
        name: p.name || p.partyId,
        opening,
        debit,
        credit,
        closing: money(opening + signedAmount(type, debit, credit)),
      };
    })
    .filter((r) => r.opening !== 0 || r.debit !== 0 || r.credit !== 0)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.key.localeCompare(b.key));
  const sum = (pick: (r: SubAccountRow) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const opening = money(account.opening - sum((r) => r.opening));
  const debit = money(account.debit - sum((r) => r.debit));
  const credit = money(account.credit - sum((r) => r.credit));
  const unassigned: SubAccountRow | null = opening === 0 && debit === 0 && credit === 0
    ? null
    : { key: "none", partyId: "", side: "", name: NO_SUB_ACCOUNT, opening, debit, credit, closing: money(opening + signedAmount(type, debit, credit)) };
  return { rows, unassigned };
}

export type LedgerLineLike = {
  date: string;
  no: string;
  kind: string;
  debit: number;
  credit: number;
  balance: number;
  detail?: string;
  partyId?: string;
  partySide?: string;
};

export type SubAccountGroup<L extends LedgerLineLike = LedgerLineLike> = {
  row: SubAccountRow;
  lines: L[];
};

/**
 * Lines under their party (the balance runs inside the party, starting at the party's opening); lines with no
 * party, or a party the summary does not list, go under "No sub-account". Groups with nothing to show are left out.
 */
export function groupLedgerLines<L extends LedgerLineLike>(
  type: string,
  lines: L[],
  sub: { rows: SubAccountRow[]; unassigned: SubAccountRow | null },
): Array<SubAccountGroup<L>> {
  const byKey = new Map<string, SubAccountRow>();
  for (const r of sub.rows) byKey.set(r.partyId, r);
  const bucket = new Map<string, L[]>();
  for (const line of lines) {
    const key = line.partyId && byKey.has(line.partyId) ? line.partyId : "";
    const list = bucket.get(key) || [];
    list.push(line);
    bucket.set(key, list);
  }
  const groups: Array<SubAccountGroup<L>> = [];
  const make = (row: SubAccountRow, list: L[]) => {
    let run = row.opening;
    groups.push({
      row,
      lines: list.map((line) => {
        run += signedAmount(type, line.debit, line.credit);
        return { ...line, balance: money(run) };
      }),
    });
  };
  for (const row of sub.rows) make(row, bucket.get(row.partyId) || []);
  const loose = bucket.get("") || [];
  if (sub.unassigned || loose.length) {
    make(sub.unassigned || { key: "none", partyId: "", side: "", name: NO_SUB_ACCOUNT, opening: 0, debit: 0, credit: 0, closing: 0 }, loose);
  }
  return groups;
}

export function subAccountTotals(rows: SubAccountRow[], unassigned: SubAccountRow | null) {
  const all = unassigned ? [...rows, unassigned] : rows;
  const sum = (pick: (r: SubAccountRow) => number) => money(all.reduce((n, r) => n + pick(r), 0));
  return { opening: sum((r) => r.opening), debit: sum((r) => r.debit), credit: sum((r) => r.credit), closing: sum((r) => r.closing) };
}
