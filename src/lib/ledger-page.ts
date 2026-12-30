import { money } from "@/lib/money";

/** Lines shown on the account ledger screen. Print and Excel still use the full list. */
export const LEDGER_PAGE_SIZE = 100;

export type LedgerMove = { debit: number; credit: number };

/** Same sign as the account ledger: assets and expenses grow with debits; the other types grow with credits. */
export function ledgerSigned(type: string, debit: number, credit: number): number {
  return type === "ASSET" || type === "EXPENSE" ? debit - credit : credit - debit;
}

/**
 * Running balance, matching the account ledger: add every movement, then round only the figure that is shown.
 * `start` is the unrounded balance before these lines.
 */
export function walkLedger<T extends LedgerMove>(type: string, start: number, lines: readonly T[]): { lines: Array<T & { balance: number }>; raw: number } {
  let run = start;
  const out = lines.map((line) => {
    run += ledgerSigned(type, line.debit, line.credit);
    return { ...line, balance: money(run) };
  });
  return { lines: out, raw: run };
}

/** Which closing entries the screen leaves out. Operating wins over pre-close, as the ledger does today. */
export function ledgerHideMode(input: { operating?: boolean; preClose?: boolean }): "none" | "operating" | "pre" {
  if (input.operating) return "operating";
  if (input.preClose) return "pre";
  return "none";
}

export function clampLedgerPage(count: number, page: number, pageSize: number): { page: number; pages: number; offset: number } {
  const size = Math.min(LEDGER_PAGE_SIZE, Math.max(1, Math.floor(pageSize) || LEDGER_PAGE_SIZE));
  const pages = Math.max(1, Math.ceil(count / size));
  const current = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  return { page: current, pages, offset: (current - 1) * size };
}
