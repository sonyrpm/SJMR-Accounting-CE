/**
 * Fix 934: what happens when an invoice takes a customer above the credit limit. Pure: shared by the server and the window.
 * The server refuses the save with this marker and the figures; the window asks (WARN: Save anyway, STOP: a written reason, only for a
 * person with the right) and sends the same save again with the answer (`creditLimitOk`).
 */
import { money, moneyHalfUnit } from "./money.ts";

export type CreditRule = "SHOW" | "WARN" | "STOP";
export const CREDIT_LIMIT_PREFIX = "CREDIT_LIMIT: ";
export const CREDIT_REASON_MIN = 5;
export const CREDIT_REASON_MAX = 300;

export function creditRuleOf(raw: unknown): CreditRule {
  const rule = String(raw ?? "").trim().toUpperCase();
  return rule === "WARN" || rule === "STOP" ? rule : "SHOW";
}

/** Whole days, 1 to 999; anything else is the standard 60. */
export function creditOverdueDays(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : 60;
}

export type CreditOverdue = { amount: number; count: number; oldestDays: number; allowedDays: number };
export type CreditFigures = { balance: number; cheques: number; adds: number; after: number; limit: number; over: number };
export type CreditAsk = {
  key: string;
  rule: "WARN" | "STOP";
  /** This person may save above the limit (only asked for while the rule is STOP). */
  may: boolean;
  customerId: string;
  name: string;
  /** Null when the person may not see customer balances, or when only the overdue rule was met. */
  figures: CreditFigures | null;
  /** The limit is passed (also when the figures are hidden). */
  overLimit: boolean;
  overdue: CreditOverdue | null;
  /** The person may enter receipts. */
  receipts: boolean;
};

/**
 * `balance` = the customer's balance without this invoice, `adds` = what the invoice puts on it, `prior` = what the same invoice put on it
 * before this edit. An invoice that adds nothing, or not more than before, is never questioned.
 */
export function creditProblem(c: {
  balance: number;
  cheques?: number;
  adds: number;
  prior?: number;
  limit: number | null | undefined;
  overdue?: CreditOverdue | null;
}): { figures: CreditFigures | null; overdue: CreditOverdue | null } | null {
  const adds = money(c.adds);
  if (adds < moneyHalfUnit() || adds < money(c.prior || 0) + moneyHalfUnit()) return null;
  const limit = money(Number(c.limit) || 0);
  const cheques = money(Math.max(0, c.cheques || 0));
  const after = money(c.balance + cheques + adds);
  const over = limit > 0 ? money(after - limit) : 0;
  const figures = over >= moneyHalfUnit() ? { balance: money(c.balance), cheques, adds, after, limit, over } : null;
  // A customer whose account is settled or in credit has no late payment, whatever the single invoices say.
  const late = c.overdue && c.overdue.count > 0 && money(c.balance) >= moneyHalfUnit() ? c.overdue : null;
  return figures || late ? { figures, overdue: late } : null;
}

/** The question belongs to these figures: when they change before the answer comes back, it is asked again. */
export function creditKey(customerId: string, p: { figures: CreditFigures | null; overdue: CreditOverdue | null }): string {
  return [customerId, p.figures ? `${p.figures.after}/${p.figures.limit}` : "-", p.overdue ? `${p.overdue.amount}/${p.overdue.oldestDays}` : "-"].join("|");
}

export const creditRefusal = (ask: CreditAsk) => `${CREDIT_LIMIT_PREFIX}${JSON.stringify(ask)}`;

/** The question inside a refused save, or null when the error is something else. */
export function creditAskOf(err: unknown): CreditAsk | null {
  const text = err instanceof Error ? err.message : String(err ?? "");
  const at = text.indexOf(CREDIT_LIMIT_PREFIX);
  if (at < 0) return null;
  try {
    const ask = JSON.parse(text.slice(at + CREDIT_LIMIT_PREFIX.length)) as CreditAsk;
    return ask && typeof ask.key === "string" && (ask.rule === "WARN" || ask.rule === "STOP") ? ask : null;
  } catch {
    return null;
  }
}

/** The answer a save carries. */
export function creditOkOf(data: unknown): { key: string; reason: string } | null {
  const raw = data && typeof data === "object" ? (data as { creditLimitOk?: unknown }).creditLimitOk : null;
  if (!raw || typeof raw !== "object") return null;
  const key = String((raw as { key?: unknown }).key ?? "");
  return key ? { key, reason: String((raw as { reason?: unknown }).reason ?? "").trim().slice(0, CREDIT_REASON_MAX) } : null;
}

export const creditReasonOk = (reason: string) => reason.trim().length >= CREDIT_REASON_MIN;

/** One sentence for the form after "Go back". */
export function creditNotSaved(ask: CreditAsk): string {
  return ask.overLimit ? `Not saved. ${ask.name} is over the credit limit.` : `Not saved. ${ask.name} has invoices that are too long overdue.`;
}

/** How much of the limit is used, for the small bar. */
export function creditUse(balance: number, limit: number | null | undefined): { pct: number; tone: "ok" | "near" | "over"; left: number; over: number } | null {
  const cap = money(Number(limit) || 0);
  if (cap <= 0) return null;
  const used = money(balance);
  const over = money(used - cap);
  const pct = Math.max(0, Math.min(100, Math.round((used / cap) * 100)));
  return { pct, tone: over >= moneyHalfUnit() ? "over" : used / cap >= 0.9 ? "near" : "ok", left: money(Math.max(0, cap - used)), over: over >= moneyHalfUnit() ? over : 0 };
}
