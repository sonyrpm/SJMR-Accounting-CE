/**
 * Fix 406: payment terms (days and label), credit limit and the due date of an invoice or bill.
 * Pure helpers; the server stamps the due date and warns about the credit limit (it never blocks a save).
 */
import { money } from "./money.ts";
/** Days of credit in SJMR terms text ("Net 30", "30 days", "30"); 0 when none is written ("AS AGREED", "Cash", ""). */
export function termsDays(text: string): number {
  const t = String(text || "").trim();
  const m = /(\d{1,3})\s*(?:days?|d)\b/i.exec(t) || /^net\s*(\d{1,3})$/i.exec(t) || /^(\d{1,3})$/.exec(t);
  return m ? Number(m[1]) : 0;
}

export function termsLabel(days: number): string {
  return days > 0 ? `Net ${days}` : "Due on Receipt";
}


export function isIsoDate(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  d.setUTCDate(d.getUTCDate() + Math.trunc(days || 0));
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${String(from).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(to).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : 0;
}

/** Credit days typed on a customer / supplier: a whole number 0 to 999; empty = none (null). */
export function cleanTermsDays(raw: unknown): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error("Payment terms must be whole days from 0 to 999");
  return n;
}

/** Credit limit typed on a customer / supplier: zero or more; empty or 0 = no limit (null). */
export function cleanCreditLimit(raw: unknown): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) throw new Error("Credit limit must be zero or more");
  return n > 0 ? money(n) : null;
}

/** The label shown for a party's terms: the typed one, else "Net N" / "Due on Receipt" from the days. */
export function partyTermsLabel(days: number | null, label: unknown): string {
  const typed = String(label ?? "").trim().slice(0, 60);
  if (typed) return typed;
  return days == null ? "" : termsLabel(days);
}

/**
 * Due date of a document: the date typed on it (not before the document date), else the document date plus the days of its
 * terms text ("Net 30", "30 days"), else plus the party's credit days, else the document date itself.
 */
export function dueDateFor(docDate: string, opts: { typed?: unknown; termsText?: string | null; partyDays?: number | null }): string {
  const date = String(docDate || "").slice(0, 10);
  const typed = String(opts.typed ?? "").trim();
  if (typed) {
    if (!isIsoDate(typed)) throw new Error("Due date is not a valid date");
    if (typed < date) throw new Error("Due date cannot be before the document date");
    return typed;
  }
  const fromText = termsDays(String(opts.termsText || ""));
  const days = fromText > 0 ? fromText : Math.max(0, Math.trunc(Number(opts.partyDays) || 0));
  return addDays(date, days);
}

/** Non-blocking note when a party's balance is above its credit limit; "" otherwise (or no limit). */
export function creditLimitNote(name: string, balance: number, limit: number | null | undefined, decimals = 2): string {
  const cap = Number(limit) || 0;
  if (cap <= 0) return "";
  const bal = money(balance);
  if (bal <= cap + 0.004) return "";
  return `${name || "This party"} is over the credit limit: balance ${bal.toFixed(decimals)}, limit ${money(cap).toFixed(decimals)}.`;
}
