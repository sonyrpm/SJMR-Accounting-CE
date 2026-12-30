/** Fix 936: repeating invoices. A plan keeps the lines; the invoice is made by the normal save when a person presses the button. */
export type RepeatUnit = "WEEK" | "MONTH" | "YEAR";
export type RepeatLine = {
  itemId?: string; description: string; extraDesc?: string; unit?: string; quantity: number; unitPrice: number; unitPriceIncl?: number | null;
  taxRateId?: string; incomeAccount?: string; incomeSource?: string;
};
export type RepeatPayload = {
  items: RepeatLine[]; discount: number; taxRateId: string; vatKind: string; terms: string; paymentTerms: string; salesPerson: string; notes: string; placeOfSupplyId: string;
};
export const REPEAT_MAX_BEHIND = 60;

const DAY = 86400000, ISO = /^\d{4}-\d{2}-\d{2}$/;
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const isDay = (d: unknown): d is string => typeof d === "string" && ISO.test(d) && !Number.isNaN(at(d)) && new Date(at(d)).toISOString().slice(0, 10) === d;
export const dayAfter = (d: string, n = 1) => new Date(at(d) + n * DAY).toISOString().slice(0, 10);
export const cleanUnit = (v: unknown): RepeatUnit => (v === "WEEK" || v === "YEAR" ? v : "MONTH");

/** The n-th date of a plan (0 = the start). Counted from the start, so the 31st stays the 31st after a short month. */
export function occurrence(start: string, every: number, unit: RepeatUnit, n: number): string {
  if (unit === "WEEK") return dayAfter(start, 7 * every * n);
  const [y, m, d] = start.split("-").map(Number), months = m - 1 + (unit === "YEAR" ? 12 : 1) * every * n;
  const year = y + Math.floor(months / 12), month = ((months % 12) + 12) % 12, last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The first date of the plan after `after`. */
export function nextDate(start: string, every: number, unit: RepeatUnit, after: string): string {
  if (after < start) return start;
  const days = unit === "WEEK" ? 7 * every : unit === "YEAR" ? 366 * every : 31 * every;
  let n = Math.max(0, Math.floor((at(after) - at(start)) / DAY / days) - 1);
  while (occurrence(start, every, unit, n) <= after) n += 1;
  return occurrence(start, every, unit, n);
}

/** Every date that is due up to today. */
export function dueDates(plan: { start: string; every: number; unit: RepeatUnit; next: string; end: string; active: boolean }, today: string): string[] {
  const out: string[] = [];
  if (!plan.active) return out;
  for (let d = plan.next; d <= today && (!plan.end || d <= plan.end) && out.length < REPEAT_MAX_BEHIND; d = nextDate(plan.start, plan.every, plan.unit, d)) out.push(d);
  return out;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dmy = (d: string) => d.split("-").reverse().join("/");
/** {month} = January 2027, {period} = 05/01/2027 to 04/02/2027, {year} = 2027. */
export function fillWords(text: string, date: string, every: number, unit: RepeatUnit): string {
  const [y, m] = date.split("-");
  return String(text || "")
    .replace(/\{month\}/gi, `${MONTHS[Number(m) - 1]} ${y}`)
    .replace(/\{year\}/gi, y)
    .replace(/\{period\}/gi, `${dmy(date)} to ${dmy(dayAfter(occurrence(date, every, unit, 1), -1))}`);
}

export function scheduleWords(every: number, unit: RepeatUnit, start: string): string {
  const [, m, d] = start.split("-").map(Number), day = `day ${d}`;
  if (unit === "WEEK") return every === 1 ? "Every week" : `Every ${every} weeks`;
  if (unit === "YEAR") return `${every === 1 ? "Every year" : `Every ${every} years`} on ${d} ${MONTHS[m - 1]}`;
  return `${every === 1 ? "Every month" : `Every ${every} months`} on ${day}`;
}

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
/** Only the fields a plan may keep, with checked numbers. */
export function cleanPayload(raw: unknown): RepeatPayload {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const items = (Array.isArray(r.items) ? r.items : []).slice(0, 500).map((it: Record<string, unknown>) => {
    const quantity = Number(it.quantity), unitPrice = Number(it.unitPrice), incl = it.unitPriceIncl == null || it.unitPriceIncl === "" ? null : Number(it.unitPriceIncl);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Every line needs a quantity above zero.");
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || (incl !== null && !Number.isFinite(incl))) throw new Error("Every line needs a price of zero or more.");
    return {
      itemId: text(it.itemId, 100), description: text(it.description, 500), extraDesc: String(it.extraDesc ?? "").slice(0, 4000), unit: text(it.unit ?? it.unitCode, 30), quantity, unitPrice, unitPriceIncl: incl,
      taxRateId: text(it.taxRateId, 100), incomeAccount: text(it.incomeAccount, 40), incomeSource: text(it.incomeSource, 40),
    };
  }).filter((it) => it.description);
  if (!items.length) throw new Error("The plan needs at least one line.");
  const discount = Number(r.discount) || 0;
  if (discount < 0) throw new Error("The discount cannot be below zero.");
  return {
    items, discount, taxRateId: text(r.taxRateId, 100), vatKind: text(r.vatKind, 20) || "STANDARD", terms: text(r.terms, 200) || "AS AGREED", paymentTerms: text(r.paymentTerms ?? r.terms, 200) || "AS AGREED",
    salesPerson: text(r.salesPerson, 120), notes: String(r.notes ?? "").slice(0, 2000), placeOfSupplyId: text(r.placeOfSupplyId, 100),
  };
}
