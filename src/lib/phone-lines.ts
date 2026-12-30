import { evaluateExpr } from "@/lib/calc-expr";
import { money } from "@/lib/money";

/** Fix 821: phone line cards (Split by expense and Expense entry). The PC screens do not use this file. */

export type PadResult = { ok: true; value: number } | { ok: false; error: string };

/** The amount pad's sum, worked out with the same rules as the amount box: left to right, no negative amount, 2 decimals. */
export function padResult(text: string): PadResult {
  if (!text.trim()) return { ok: true, value: 0 };
  if (text.length > 200) return { ok: false, error: "Calculation is too long" };
  const result = evaluateExpr(text, "basic");
  if (!result.ok) return { ok: false, error: "Finish the sum" };
  if (result.value < 0) return { ok: false, error: "Amount cannot be negative" };
  return { ok: true, value: money(result.value) };
}

const SIGNS = ["+", "-", "*", "/"];

/** One key on the pad: a digit, ".", a sign or "back". A sign never starts the sum or follows another sign: it replaces it. */
export function padPress(text: string, key: string): string {
  if (key === "back") return text.slice(0, -1);
  if (text.length >= 200) return text;
  const last = text.slice(-1);
  if (SIGNS.includes(key)) {
    if (!text) return text;
    return SIGNS.includes(last) ? text.slice(0, -1) + key : text + key;
  }
  if (key === ".") {
    const part = text.split(/[+\-*/]/).at(-1) ?? "";
    if (part.includes(".")) return text;
    return text + (part ? "." : "0.");
  }
  if (/^\d$/.test(key)) {
    const part = text.split(/[+\-*/]/).at(-1) ?? "";
    if (/\.\d\d$/.test(part)) return text; // 2 decimals is enough for money
    return part === "0" ? text.slice(0, -1) + key : text + key;
  }
  return text;
}

/** What the pad starts with for a line: the sum typed before, else the amount, else empty. */
export function padStart(amount: number, calc?: string): string {
  if (calc && /[+\-*/]/.test(calc)) return calc;
  return Number.isFinite(amount) && amount > 0 ? String(amount) : "";
}

/** The sum kept with the line: "" when it is one plain number. */
export function padCalc(text: string): string {
  const typed = text.replace(/\s+/g, "");
  return /^\d+(\.\d+)?$/.test(typed) ? "" : typed;
}

/** A line card's look: used (has an amount), needs an account, not used yet (account chosen, 0.00) or blank (new, nothing chosen). */
export type LineState = "filled" | "noAccount" | "unused" | "blank";
export function lineState(l: { code: string; amount: number }): LineState {
  const has = !Number.isFinite(l.amount) || l.amount > 0;
  if (has) return l.code ? "filled" : "noAccount";
  return l.code ? "unused" : "blank";
}

export type SplitCheck =
  | { kind: "ok"; count: number; sum: number }
  | { kind: "none" }
  | { kind: "account"; line: number }
  | { kind: "short"; amount: number }
  | { kind: "over"; amount: number };

/** Why Done is on or off in Split by expense. `aim` is the amount paid (0: none typed, the lines total becomes the amount). */
export function splitCheck(lines: Array<{ code: string; amount: number }>, aim: number): SplitCheck {
  const filled = lines.map((l, i) => ({ ...l, line: i + 1 })).filter((l) => !Number.isFinite(l.amount) || l.amount > 0);
  if (!filled.length) return { kind: "none" };
  const missing = filled.find((l) => !l.code || !Number.isFinite(l.amount));
  if (missing) return { kind: "account", line: missing.line };
  const sum = money(filled.reduce((s, l) => s + l.amount, 0));
  if (aim > 0) {
    const left = money(aim - sum);
    if (left > 0) return { kind: "short", amount: left };
    if (left < 0) return { kind: "over", amount: money(-left) };
  }
  return { kind: "ok", count: filled.length, sum };
}

/** Why Review & save is off in Expense entry, in the order a person fixes it. */
export type ExpenseCheck = { kind: "ok" } | { kind: "none" } | { kind: "account"; line: number } | { kind: "amount"; line: number } | { kind: "paid" };
export function expenseCheck(lines: Array<{ code: string; amount: number; included: boolean }>, isExpense: (code: string) => boolean, paidOk: boolean): ExpenseCheck {
  const rows = lines.map((l, i) => ({ ...l, line: i + 1 })).filter((l) => l.included);
  if (!rows.length) return { kind: "none" };
  const noAccount = rows.find((l) => !isExpense(l.code));
  if (noAccount) return { kind: "account", line: noAccount.line };
  const noAmount = rows.find((l) => !Number.isFinite(l.amount) || money(l.amount) <= 0);
  if (noAmount) return { kind: "amount", line: noAmount.line };
  return paidOk ? { kind: "ok" } : { kind: "paid" };
}
