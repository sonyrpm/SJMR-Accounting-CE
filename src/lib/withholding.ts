/**
 * Fix 957 (General companies): withholding tax. A customer keeps a part of what they owe and pays it to the tax office; or this company
 * keeps a part of what it owes a vendor. The invoice stays in full. On the receipt / payment the part kept back settles the document
 * like a settlement discount does: `discount_amount` holds everything settled without cash and `wht_amount` says how much of it is tax
 * kept back, so balances, statements, cheques and allocations need no second rule. Only the journal, the screens and the prints split it.
 * Rules without React or the database.
 */
import type { AllocLine } from "@/lib/allocations";
import { amountFromTicks, refitLines } from "@/lib/draft-amount";
import { money } from "@/lib/money";
import type { GeneralWithholding } from "@/lib/tax/packs/gen/profile";

/** `sales` = customers keep it back from us (receipts); `purchases` = we keep it back from vendors (payments). */
export type WhtSide = "sales" | "purchases";
/** One tax kept back on a saved receipt or payment. `code` = the account it was posted on. */
export type WhtLine = { id: string; name: string; pct: number; amount: number; code: string };
export type WhtCert = { no: string; date: string };
export type WhtCerts = Record<string, WhtCert>;
/** A document that is settled: price before tax, tax and total of the whole document. */
export type WhtDoc = { id: string; net: number; tax: number; total: number };

export const CERT_MAX = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const cents = (n: unknown) => money(Number(n) || 0);

const objects = (raw: unknown): Record<string, unknown>[] => {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v || "[]"); } catch { v = []; }
  }
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object") : [];
};

/** The saved lines (JSON text of receipts / vendor_payments wht_lines). */
export function parseWhtLines(raw: unknown): WhtLine[] {
  return objects(raw)
    .map((r) => ({ id: String(r.id || ""), name: String(r.name || ""), pct: Number(r.pct) || 0, amount: cents(r.amount), code: String(r.code || "") }))
    .filter((l) => l.id && l.code && l.amount > 0);
}

/** The certificate numbers (JSON text of wht_certs), by the id of the tax. */
export function parseWhtCerts(raw: unknown): WhtCerts {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v || "{}"); } catch { v = {}; }
  }
  const out: WhtCerts = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [id, c] of Object.entries(v as Record<string, unknown>)) {
    const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const no = String(o.no || "").trim();
    const date = String(o.date || "").trim();
    if (no || date) out[id] = { no, date };
  }
  return out;
}

export const whtTotal = (lines: ReadonlyArray<{ amount: number }>) => money(lines.reduce((n, l) => n + l.amount, 0));

/** The settlement discount alone: what was settled without cash, less the tax kept back. */
export const plainDiscount = (discountAmount: unknown, whtAmount: unknown) => cents(cents(discountAmount) - cents(whtAmount));

export const whtKinds = (list: readonly GeneralWithholding[], side: WhtSide) => list.filter((w) => w.scope === "both" || w.scope === side);

export const whtText = (l: { name: string; pct: number }) => `${l.name}${l.pct ? ` ${l.pct}%` : ""}`;

/** What is kept back when `lines` settle these documents: the percent of the price, the total or the tax of the part that is settled. */
export function suggestWithheld(kind: Pick<GeneralWithholding, "pct" | "base">, docs: ReadonlyMap<string, WhtDoc>, lines: readonly AllocLine[]): number {
  let base = 0;
  for (const line of lines) {
    const doc = docs.get(line.id);
    if (!doc || !(doc.total > 0)) continue;
    const share = line.amount / doc.total;
    base += (kind.base === "total" ? doc.total : kind.base === "tax" ? doc.tax : doc.net) * share;
  }
  return money((base * kind.pct) / 100);
}

/**
 * The money of a voucher after something changed (a tick, the discount, the tax kept back).
 * Amount not typed: the ticks add it up, less what is settled without cash. Amount typed: it stays; the documents are paid out of the
 * amount plus what is settled without cash. The tax kept back grows with what is settled, so this goes round until nothing moves.
 */
export function settleVoucher(o: { typed: boolean; cash: number; was: number; lines: AllocLine[]; rooms: ReadonlyMap<string, number>; nonCash: (lines: AllocLine[]) => number }): { lines: AllocLine[]; amount: number | null } {
  if (!o.typed) return { lines: o.lines, amount: amountFromTicks(o.lines, o.nonCash(o.lines)) };
  let pool = money(o.cash + o.nonCash(o.lines));
  let lines = refitLines(o.lines, o.rooms, o.was, pool);
  for (let i = 0; i < 60; i += 1) {
    const next = money(o.cash + o.nonCash(lines));
    if (next === pool) break;
    const more = refitLines(lines, o.rooms, pool, next);
    pool = next;
    lines = more;
  }
  return { lines, amount: null };
}

/** Checks the certificate fields. Returns the clean pair or a plain reason. */
export function checkCert(no: unknown, date: unknown): { ok: true; value: WhtCert } | { ok: false; error: string } {
  const text = Array.from(String(no ?? "")).filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join("").trim();
  const day = String(date ?? "").trim();
  if (text.length > CERT_MAX) return { ok: false, error: `The certificate number can have up to ${CERT_MAX} characters.` };
  if (day && (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)))) return { ok: false, error: "The certificate date is not a date." };
  return { ok: true, value: { no: text, date: day } };
}

/**
 * Server side: the rows typed on a receipt or payment. `saved` = the lines of the voucher that is edited: a tax that was taken out of
 * the setup since keeps its name and account on that voucher. `limit` = what the voucher settles without cash.
 */
export function checkWithheld(raw: unknown, kinds: readonly GeneralWithholding[], side: WhtSide, saved: readonly WhtLine[], limit: number): { ok: true; lines: WhtLine[]; certs: WhtCerts } | { ok: false; error: string } {
  const lines: WhtLine[] = [];
  const certs: WhtCerts = {};
  const allowed = whtKinds(kinds, side);
  for (const row of objects(raw)) {
    const id = String(row.id || "");
    const typed = Number(row.amount);
    if (row.amount !== "" && row.amount != null && (!Number.isFinite(typed) || typed < 0)) return { ok: false, error: "The tax kept back must be 0 or more." };
    const amount = cents(row.amount);
    if (amount <= 0) continue;
    if (lines.some((l) => l.id === id)) return { ok: false, error: "A tax kept back is in the list twice." };
    const old = saved.find((l) => l.id === id);
    const now = allowed.find((k) => k.id === id);
    if (!old && !now) return { ok: false, error: "This tax kept back is not in the tax setup of the company. Open the form again." };
    lines.push(old ? { ...old, amount } : { id, name: now!.name, pct: now!.pct, amount, code: side === "sales" ? now!.asset : now!.liability });
    const cert = checkCert(row.cert, row.certDate);
    if (!cert.ok) return { ok: false, error: `${lines.at(-1)!.name}: ${cert.error}` };
    if (cert.value.no || cert.value.date) certs[id] = cert.value;
  }
  if (whtTotal(lines) - limit > 0.000001) return { ok: false, error: "The tax kept back is more than what is settled without cash." };
  return { ok: true, lines, certs };
}

/** The JSON columns as they are written (null = none, so a voucher without it looks as before). */
export const whtColumns = (lines: WhtLine[], certs: WhtCerts) => ({
  amount: whtTotal(lines),
  lines: lines.length ? JSON.stringify(lines) : null,
  certs: Object.keys(certs).length ? JSON.stringify(certs) : null,
});

/** The tax kept back of a saved row, for screens and prints. */
export function whtOfRow(r: Record<string, unknown>): { whtAmount: number; withheld: Array<WhtLine & { cert: string; certDate: string }> } {
  const certs = parseWhtCerts(r.wht_certs);
  const withheld = parseWhtLines(r.wht_lines).map((l) => ({ ...l, cert: certs[l.id]?.no || "", certDate: certs[l.id]?.date || "" }));
  return { whtAmount: whtTotal(withheld), withheld };
}

// ---------------------------------------------------------------------------------------------------- the boxes of a voucher form

/** What is typed on a receipt or payment form. A row without `amount` follows the documents that are ticked. */
export type WhtState = { on: boolean; rows: Record<string, { amount?: string; cert: string; certDate: string }> };
export const NO_WHT: WhtState = { on: false, rows: {} };
export type HeldKind = Pick<GeneralWithholding, "id" | "name" | "pct" | "base">;
export type HeldRow = HeldKind & { text: string; amount: number; suggested: number; typed: boolean; cert: string; certDate: string };

/** The taxes offered on a form: those of a saved voucher as they were saved, then the others of the setup. */
export const heldKinds = (setup: readonly HeldKind[], saved: ReadonlyArray<Pick<WhtLine, "id" | "name" | "pct">> = []): HeldKind[] =>
  [...saved.map((l) => ({ id: l.id, name: l.name, pct: l.pct, base: setup.find((k) => k.id === l.id)?.base ?? ("net" as const) })), ...setup.filter((k) => !saved.some((l) => l.id === k.id))];

export function heldRows(kinds: readonly HeldKind[], state: WhtState, docs: ReadonlyMap<string, WhtDoc>, lines: readonly AllocLine[]): HeldRow[] {
  if (!state.on) return [];
  return kinds.map((k) => {
    const own = state.rows[k.id];
    const suggested = suggestWithheld(k, docs, lines);
    const text = own?.amount ?? (suggested ? String(suggested) : "");
    return { ...k, text, amount: Math.max(0, cents(text)), suggested, typed: own?.amount !== undefined, cert: own?.cert || "", certDate: own?.certDate || "" };
  });
}

export const heldPayload = (rows: readonly HeldRow[]) => rows.filter((r) => r.amount > 0).map((r) => ({ id: r.id, amount: r.amount, cert: r.cert, certDate: r.certDate }));

/** The form of a saved voucher: its own taxes with their figures; the other ones stay empty until something is typed. */
export function heldStateOf(kinds: readonly HeldKind[], saved: ReadonlyArray<{ id: string; amount: number; cert: string; certDate: string }>): WhtState {
  if (!saved.length) return NO_WHT;
  return { on: true, rows: Object.fromEntries(kinds.map((k) => { const l = saved.find((x) => x.id === k.id); return [k.id, { amount: l ? String(l.amount) : "", cert: l?.cert || "", certDate: l?.certDate || "" }]; })) };
}
