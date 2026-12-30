/**
 * Fix 285: rules of the phone card lists (tax invoices, receipts, purchase bills, vendor payments). Pure: no screen, no network.
 * The phone shows one compact card per document, grouped by day, with filter chips and a total. A document is "overdue" when it is
 * unpaid and older than 30 days (SJMR stores no due date: the same rule as the dashboard's Overdue card).
 */
export const OVERDUE_DAYS = 30;

export type DocFilter = "all" | "unpaid" | "overdue" | "paid";
export const DOC_FILTERS: Array<{ key: DocFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "unpaid", label: "Unpaid" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
];

export type DocFields = { date: string; balance: number; status: string };

const dayNumber = (iso: string): number => {
  const [y, m, d] = String(iso || "").slice(0, 10).split("-").map((x) => Number(x));
  if (!y || !m || !d) return NaN;
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
};

/** Whole days from the document date to `today` (both yyyy-mm-dd). NaN when a date is not valid. */
export function daysOld(date: string, today: string): number {
  return dayNumber(today) - dayNumber(date);
}

const CLOSED = new Set(["CANCELLED", "VOID", "DRAFT"]);
export const isCancelled = (status: string): boolean => CLOSED.has(String(status || "").toUpperCase());
export const isPaidDoc = (d: DocFields): boolean => String(d.status || "").toUpperCase() === "PAID" || (!isCancelled(d.status) && Number(d.balance) <= 0.005);
export const isUnpaidDoc = (d: DocFields): boolean => !isCancelled(d.status) && !isPaidDoc(d);

export function isOverdueDoc(d: DocFields, today: string, days = OVERDUE_DAYS): boolean {
  if (!isUnpaidDoc(d)) return false;
  const age = daysOld(d.date, today);
  return Number.isFinite(age) && age > days;
}

export function matchesFilter(d: DocFields, filter: DocFilter, today: string): boolean {
  if (filter === "paid") return isPaidDoc(d);
  if (filter === "unpaid") return isUnpaidDoc(d);
  if (filter === "overdue") return isOverdueDoc(d, today);
  return true;
}

export function filterCounts(rows: DocFields[], today: string): Record<DocFilter, number> {
  const out: Record<DocFilter, number> = { all: rows.length, unpaid: 0, overdue: 0, paid: 0 };
  for (const r of rows) {
    if (isPaidDoc(r)) out.paid += 1;
    if (isUnpaidDoc(r)) out.unpaid += 1;
    if (isOverdueDoc(r, today)) out.overdue += 1;
  }
  return out;
}

/** What is still to be paid on the rows given (cancelled and paid rows count nothing), in fils-safe cents. */
export function dueTotal(rows: DocFields[]): number {
  let cents = 0;
  for (const r of rows) if (isUnpaidDoc(r)) cents += Math.round(Number(r.balance) * 1000);
  return cents / 1000;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Today · 11 Nov", "Yesterday · 10 Nov", or "09 Nov 2026". */
export function dayLabel(date: string, today: string): string {
  const [y, m, d] = String(date || "").slice(0, 10).split("-");
  if (!y || !m || !d) return "No date";
  const short = `${d} ${MONTHS[Number(m) - 1] || m}`;
  const age = daysOld(date, today);
  if (age === 0) return `Today · ${short}`;
  if (age === 1) return `Yesterday · ${short}`;
  return `${short} ${y}`;
}

export type DayGroup<T> = { key: string; label: string; rows: T[] };
/** Groups consecutive rows of the same day (the list order is kept: a list sorted by anything else just gets more groups). */
export function groupByDay<T>(rows: T[], dateOf: (row: T) => string, today: string): Array<DayGroup<T>> {
  const out: Array<DayGroup<T>> = [];
  for (const row of rows) {
    const key = String(dateOf(row) || "").slice(0, 10);
    const last = out[out.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else out.push({ key, label: dayLabel(key, today), rows: [row] });
  }
  return out;
}

export type PhoneTone = "ok" | "wait" | "bad" | "none";
/** The chip of a document: PAID green, unpaid amber, OVERDUE red with the age in days, cancelled red. */
export function docChip(d: DocFields, today: string): { text: string; tone: PhoneTone } {
  const status = String(d.status || "").toUpperCase();
  if (isCancelled(status)) return { text: status.replace("_", " "), tone: "bad" };
  if (isPaidDoc(d)) return { text: "PAID", tone: "ok" };
  if (isOverdueDoc(d, today)) return { text: `OVERDUE ${daysOld(d.date, today)}d`, tone: "bad" };
  return { text: status === "PARTIALLY_PAID" ? "PARTLY PAID" : status.replace("_", " ") || "UNPAID", tone: "wait" };
}

/** "Receive payment" / "Pay" style first action: only while something is still to be paid. */
export const hasBalance = (d: DocFields): boolean => isUnpaidDoc(d);

// ---------------------------------------------------------------- Fix 289: customers and vendors (no date: letter groups, balance filters)
export type GroupKey = { key: string; label: string };
/** Groups consecutive rows that share a key (a list sorted by name gets one group per first letter). */
export function groupByKey<T>(rows: T[], keyOf: (row: T) => GroupKey): Array<DayGroup<T>> {
  const out: Array<DayGroup<T>> = [];
  for (const row of rows) {
    const k = keyOf(row);
    const last = out[out.length - 1];
    if (last && last.key === k.key) last.rows.push(row);
    else out.push({ key: k.key, label: k.label, rows: [row] });
  }
  return out;
}

/** The letter a name is filed under: A-Z, an Arabic letter as it is, anything else "#". */
export function nameInitial(name: string): string {
  const first = Array.from(String(name || "").trim().normalize("NFD"))[0] || ""; // NFD: "É" is filed under E
  if (/[a-z]/i.test(first)) return first.toUpperCase();
  if (/[\u0600-\u06FF]/.test(first)) return first;
  return "#";
}

export type PartyFilter = "all" | "owing" | "credit" | "settled";
export const PARTY_FILTERS: Array<{ key: PartyFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "owing", label: "With balance" },
  { key: "credit", label: "Credit" },
  { key: "settled", label: "Settled" },
];
const CENT = 0.005;
export function matchesPartyFilter(balance: number, filter: PartyFilter): boolean {
  const b = Number(balance) || 0;
  if (filter === "owing") return b > CENT;
  if (filter === "credit") return b < -CENT;
  if (filter === "settled") return Math.abs(b) <= CENT;
  return true;
}
export function partyCounts(balances: number[]): Record<PartyFilter, number> {
  const out: Record<PartyFilter, number> = { all: balances.length, owing: 0, credit: 0, settled: 0 };
  for (const b of balances) {
    if (matchesPartyFilter(b, "owing")) out.owing += 1;
    else if (matchesPartyFilter(b, "credit")) out.credit += 1;
    else out.settled += 1;
  }
  return out;
}
/** Sum of the balances above zero (what is still to collect from customers / to pay to vendors), fils-safe. */
export function owingTotal(balances: number[]): number {
  let cents = 0;
  for (const b of balances) if ((Number(b) || 0) > CENT) cents += Math.round(Number(b) * 1000);
  return cents / 1000;
}
/** Sum of the credit balances (below zero), as a positive number. */
export function creditTotal(balances: number[]): number {
  let cents = 0;
  for (const b of balances) if ((Number(b) || 0) < -CENT) cents += Math.round(-Number(b) * 1000);
  return cents / 1000;
}
/** Chip of a customer / vendor balance. `owes` = the word for a balance above zero ("OWES YOU" for a customer, "YOU OWE" for a vendor). */
export function partyChip(balance: number, owes: string, credit: string): { text: string; tone: PhoneTone } | null {
  const b = Number(balance) || 0;
  if (b > CENT) return { text: owes, tone: "wait" };
  if (b < -CENT) return { text: credit, tone: "ok" };
  return null;
}

/** Chip of a document status (quotation, proforma, delivery note, purchase order ...): the same colours as the Badge in the table. */
const OK_STATUS = new Set(["PAID", "CLOSED", "RECEIVED", "ACCEPTED", "CONVERTED", "DELIVERED", "APPROVED", "COMPLETED"]);
const WAIT_STATUS = new Set(["PARTIALLY_PAID", "PARTIAL", "SENT", "ISSUED", "PENDING", "OPEN", "DRAFT", "CONFIRMED"]);
const BAD_STATUS = new Set(["CANCELLED", "REJECTED", "EXPIRED", "VOID"]);
export function statusChip(status: string): { text: string; tone: PhoneTone } | null {
  const key = String(status || "").trim().toUpperCase().replace(/\s+/g, "_");
  if (!key) return null;
  const tone: PhoneTone = OK_STATUS.has(key) ? "ok" : WAIT_STATUS.has(key) ? "wait" : BAD_STATUS.has(key) ? "bad" : "none";
  return { text: key.replace(/_/g, " "), tone };
}

/** Stock chip of an item on the phone: Non-Stock items have none, 0 or less is OUT OF STOCK, at or under the minimum is LOW, else the quantity. */
export function stockChip(qty: number, min: number, unit: string, stocked: boolean): { text: string; tone: PhoneTone } | null {
  if (!stocked) return null;
  const q = Number(qty) || 0;
  const m = Number(min) || 0;
  if (q <= 0) return { text: "OUT OF STOCK", tone: "bad" };
  const shown = `${Number.isInteger(q) ? q : Math.round(q * 1000) / 1000} ${unit || ""}`.trim();
  if (m > 0 && q <= m) return { text: `LOW · ${shown}`, tone: "wait" };
  return { text: shown, tone: "ok" };
}
