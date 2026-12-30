import { money, moneyHalfUnit } from "./money.ts";

export type PartySide = "customer" | "supplier";

export type PartyStmtLine = {
  no: string;
  date: string;
  debit: number;
  credit: number;
  kind: string;
  id?: string;
  detail?: string;
  source?: string;
  voucherId?: string;
  /** Fix 274: when the document was saved (sortable text); same-day rows follow the order they were made. */
  created?: string;
};

/**
 * Fix 228: an invoice or bill paid at once (cash, bank transfer, card) never touched the party balance: its stored effect is zero and
 * there is no receipt or payment row. The statement must show the matching "paid at once" row, or the closing balance is too high
 * (customer) or too low (vendor) by the amount of every such document.
 */
export function paidAtOnceLine(
  row: { id?: unknown; no?: unknown; date?: unknown; total?: unknown; method?: unknown; created?: unknown },
  kind: string,
  immediate: (method: string | null | undefined) => boolean,
): PartyStmtLine | null {
  if (!immediate(row.method == null ? null : String(row.method))) return null;
  const total = money(Number(row.total) || 0);
  if (total < moneyHalfUnit()) return null;
  return {
    id: `${String(row.id ?? "")}:paid`,
    no: String(row.no ?? ""),
    date: String(row.date ?? "").slice(0, 10),
    debit: 0,
    credit: total,
    kind,
    created: String((row as { created?: unknown }).created ?? ""),
  };
}

/**
 * Statement columns follow the party balance, not the general-ledger side.
 * A customer balance rises on an Accounts Receivable debit.
 * A supplier balance rises on an Accounts Payable credit.
 * A zero net is not a statement row.
 */
export function partyStatementAmounts(
  side: PartySide,
  debit: number,
  credit: number,
): { debit: number; credit: number } | null {
  const net = side === "customer" ? money(debit - credit) : money(credit - debit);
  if (net > 0.004) return { debit: net, credit: 0 };
  if (net < -0.004) return { debit: 0, credit: money(-net) };
  return null;
}

/** Fix 274: rows of one day follow the time they were saved (first made, first shown); the number only breaks a tie. */
export function statementOrder(a: { date: string; no: string; created?: string }, b: { date: string; no: string; created?: string }): number {
  return a.date.localeCompare(b.date) || String(a.created ?? "").localeCompare(String(b.created ?? "")) || a.no.localeCompare(b.no);
}

export function periodStatement<T extends { date: string; no: string; debit: number; credit: number; created?: string }>(
  all: T[],
  from?: string,
  to?: string,
) {
  const sorted = [...all].sort(statementOrder);
  let running = 0;
  let opening = 0;
  const lines: Array<T & { balance: number }> = [];
  for (const l of sorted) {
    if (from && l.date < from) {
      running = money(running + l.debit - l.credit);
      opening = running;
      continue;
    }
    if (to && l.date > to) continue;
    running = money(running + l.debit - l.credit);
    lines.push({ ...l, balance: running });
  }
  return { opening, closing: running, lines };
}

/**
 * Text under a statement row (Fix 141). The import's own mark "QuickBooks <transaction id>" is a technical key, not a description:
 * it is not shown to the customer or vendor. A real narration is shown as it is.
 */
export function statementDetail(narration: unknown): string {
  const text = String(narration ?? "").trim();
  return /^QuickBooks\s+[A-Za-z0-9-]+$/.test(text) ? "" : text;
}
