/**
 * Fix 935: bank reconciliation. Pure rules: which line of the bank statement is which entry of SJMR, and the figures of a month.
 * Ticking never changes an entry of the books. Amounts are seen from the company: money in is above zero, money out below zero.
 */
import { money, moneyHalfUnit } from "./money.ts";

export type BankLine = { id: string; date: string; text: string; chequeNo: string; amount: number; groupId: string; refused: string[] };
export type BankEntry = {
  id: string;
  voucherId: string;
  date: string;
  no: string;
  party: string;
  details: string;
  chequeNo: string;
  amount: number;
  groupId: string;
  /** Dated on or before the first start of this bank account: normally already on an earlier statement. */
  old: boolean;
};
export type BankMatch = { result: "same" | "maybe"; entryId: string };

export const BANK_DAYS_DEFAULT = 5;
export const MAYBE_DAYS = 60;
export const BANK_LINES_MAX = 5000;
export const BANK_REASON_MIN = 5;
export function bankDays(raw: unknown): number {
  const n = Number(raw);
  return raw !== null && raw !== "" && Number.isInteger(n) && n >= 0 && n <= 30 ? n : BANK_DAYS_DEFAULT;
}

export const sameAmount = (a: number, b: number) => Math.abs(money(a - b)) < moneyHalfUnit();
export const dayGap = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000));

const chequeKey = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");
/** The numbers in a statement text that can be a cheque number (3 to 12 digits), without leading zeros. */
function numbersIn(line: Pick<BankLine, "text" | "chequeNo">): Set<string> {
  const out = new Set<string>();
  for (const m of `${line.chequeNo} ${line.text}`.matchAll(/(?<![\d.,])\d{3,12}(?![\d.,]*\d)/g)) { const k = chequeKey(m[0]); if (k) out.add(k); }
  return out;
}
export function sameCheque(line: Pick<BankLine, "text" | "chequeNo">, entry: Pick<BankEntry, "chequeNo">): boolean {
  const key = chequeKey(entry.chequeNo);
  return key.length >= 2 && numbersIn(line).has(key);
}
/** Both sides name a cheque and it is not the same one. */
function otherCheque(line: BankLine, entry: BankEntry): boolean {
  const key = chequeKey(entry.chequeNo), typed = chequeKey(line.chequeNo);
  return Boolean(key && typed && key !== typed);
}

const WORDS = /[\p{L}]{3,}/gu;
const COMMON = new Set(["llc", "ltd", "limited", "trading", "company", "est", "establishment", "general", "the", "and", "fze", "fzc", "pvt", "private", "bank", "transfer", "cash", "deposit", "payment", "cheque"]);
function nameIn(line: BankLine, entry: BankEntry): boolean {
  const text = new Set((line.text.toLowerCase().match(WORDS) || []));
  return (entry.party.toLowerCase().match(WORDS) || []).some((w) => !COMMON.has(w) && text.has(w));
}

/**
 * "Same": amount and cheque number agree, or the amount agrees, the dates are at most `days` apart and there is no second candidate
 * (a customer or vendor name in the bank's text decides between several). "Maybe": the same amount further apart, or one of several.
 * Lines and entries that are ticked already must not be passed in. An entry is proposed for one line only.
 */
export function matchBank(lines: BankLine[], entries: BankEntry[], days: number): Map<string, BankMatch> {
  const out = new Map<string, BankMatch>(), used = new Set<string>();
  const byAmount = new Map<number, BankEntry[]>();
  const keyOf = (n: number) => Math.round(n * 1000);
  for (const e of entries) byAmount.set(keyOf(e.amount), [...(byAmount.get(keyOf(e.amount)) || []), e]);
  const free = (l: BankLine) => (byAmount.get(keyOf(l.amount)) || []).filter((e) => !used.has(e.id) && !l.refused.includes(e.id));
  const take = (l: BankLine, e: BankEntry, result: BankMatch["result"]) => { out.set(l.id, { result, entryId: e.id }); used.add(e.id); };

  for (const l of lines) {
    const hits = free(l).filter((e) => sameCheque(l, e));
    if (hits.length === 1) take(l, hits[0], "same");
  }
  for (let again = true; again;) {
    again = false;
    const open = lines.filter((l) => !out.has(l.id));
    const near = new Map(open.map((l) => [l.id, free(l).filter((e) => dayGap(l.date, e.date) <= days && !otherCheque(l, e))]));
    const claims = new Map<string, BankLine[]>();
    for (const l of open) for (const e of near.get(l.id) || []) claims.set(e.id, [...(claims.get(e.id) || []), l]);
    for (const l of open) {
      const all = near.get(l.id) || [];
      const named = all.filter((e) => nameIn(l, e));
      const one = all.length === 1 ? all[0] : named.length === 1 ? named[0] : null;
      if (!one || used.has(one.id)) continue;
      const rivals = (claims.get(one.id) || []).filter((x) => x.id !== l.id && !out.has(x.id));
      if (rivals.length && !(nameIn(l, one) && !rivals.some((x) => nameIn(x, one)))) continue;
      take(l, one, "same");
      again = true;
    }
  }
  for (const l of lines) {
    if (out.has(l.id)) continue;
    const near = free(l).filter((e) => dayGap(l.date, e.date) <= MAYBE_DAYS && !otherCheque(l, e))
      .sort((a, b) => Number(nameIn(l, b)) - Number(nameIn(l, a)) || dayGap(l.date, a.date) - dayGap(l.date, b.date));
    if (near[0]) take(l, near[0], "maybe");
  }
  return out;
}

/** What is still open on the statement: closing balance less the start balance and the ticked entries. */
export const leftToExplain = (closing: number, start: number, ticked: number) => money(closing - start - ticked);

export type ReconFigures = {
  book: number;
  notPresented: number;
  notCredited: number;
  /** Only when the start balance typed the first time differs from the books of that day. */
  older: number;
  should: number;
  closing: number;
  difference: number;
};
/** The bank reconciliation statement. `open` = entries up to the statement date that are not on it (without the ones before the first start). */
export function reconFigures(a: { book: number; closing: number; start: number; ticked: number; open: Array<{ amount: number }> }): ReconFigures {
  const out = money(-a.open.filter((e) => e.amount < 0).reduce((n, e) => n + e.amount, 0));
  const into = money(a.open.filter((e) => e.amount > 0).reduce((n, e) => n + e.amount, 0));
  const should = money(a.start + a.ticked);
  return { book: money(a.book), notPresented: out, notCredited: into, older: money(should - (a.book + out - into)), should, closing: money(a.closing), difference: money(a.closing - should) };
}

/** The words of a statement line that come back every month: numbers and dates left out. For "next time suggest this". */
export function ruleText(text: string): string {
  return (text.toLowerCase().match(/[\p{L}]{2,}/gu) || []).slice(0, 8).join(" ").slice(0, 80);
}

/** The same line of a file imported before: date, amount, text (and balance when the file has one). */
export function lineKey(l: { date: string; amount: number; text: string; balance?: number | null }): string {
  return [l.date, Math.round(l.amount * 1000), l.text.toLowerCase().replace(/\s+/g, " ").trim(), l.balance == null ? "" : Math.round(l.balance * 1000)].join("|");
}
/** Lines of the file that are not here yet; a line that is really twice in the file stays twice. */
export function newLines<T extends { date: string; amount: number; text: string; balance?: number | null }>(file: T[], here: Array<Parameters<typeof lineKey>[0]>): T[] {
  const have = new Map<string, number>();
  for (const l of here) { const k = lineKey(l); have.set(k, (have.get(k) || 0) + 1); }
  return file.filter((l) => { const k = lineKey(l), n = have.get(k) || 0; if (n) have.set(k, n - 1); return !n; });
}

// ---- an entry of a finished month is changed or deleted
export const BANK_DONE_MARK = "BANK_DONE:";
export type BankDone = { voucherId: string; end: string; account: string };
export const bankDoneMessage = (d: BankDone) => `This entry is in the bank reconciliation of ${d.account}, finished up to ${d.end.split("-").reverse().join("/")}. ${BANK_DONE_MARK}${JSON.stringify(d)}`;
export function bankDoneOf(err: unknown): (BankDone & { text: string }) | null {
  const text = err instanceof Error ? err.message : String(err ?? "");
  const at = text.indexOf(BANK_DONE_MARK);
  if (at < 0) return null;
  try {
    const d = JSON.parse(text.slice(at + BANK_DONE_MARK.length)) as BankDone;
    return d && typeof d.voucherId === "string" ? { ...d, text: text.slice(0, at).trim() } : null;
  } catch {
    return null;
  }
}
