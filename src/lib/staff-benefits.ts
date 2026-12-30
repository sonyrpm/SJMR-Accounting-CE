import { money } from "@/lib/money";

/** Fix 936: leave and end-of-service gratuity. The rules are numbers of the company; the start values follow the country and can be changed. */
export type BenefitRules = {
  /** Full years of service before anything is due on leaving */
  minYears: number;
  /** Days of pay for each of the first years, and for each year after them */
  firstYears: number; firstDays: number; laterDays: number;
  /** One day of pay = month pay / this */
  dayDivisor: number;
  /** Never more than this many months of pay / this amount (0 = no limit) */
  capMonths: number; capAmount: number;
  /** On leaving, count whole years only; more than six months is a year */
  wholeYears: boolean;
  /** Pay used for gratuity / for leave: basic salary, or basic and allowances */
  gratuityPay: "BASIC" | "FULL"; leavePay: "BASIC" | "FULL";
  leaveDays: number;
  /** A leave from Monday to Sunday is 7 days, or only the days that are not Friday or a holiday */
  leaveCount: "CALENDAR" | "WORKING";
};
const GULF: BenefitRules = { minYears: 1, firstYears: 5, firstDays: 21, laterDays: 30, dayDivisor: 30, capMonths: 24, capAmount: 0, wholeYears: false, gratuityPay: "BASIC", leavePay: "BASIC", leaveDays: 30, leaveCount: "CALENDAR" };
const INDIA: BenefitRules = { ...GULF, minYears: 5, firstDays: 15, laterDays: 15, dayDivisor: 26, capMonths: 0, capAmount: 2000000, wholeYears: true, leaveDays: 15, leaveCount: "WORKING" };
export const startRules = (regime: string): BenefitRules => ({ ...(regime === "IN" ? INDIA : GULF) });

const LIMITS: Record<string, [number, number, string]> = {
  minYears: [0, 20, "Years before gratuity is due"], firstYears: [0, 50, "First years"], firstDays: [0, 366, "Days a year in the first years"], laterDays: [0, 366, "Days a year after that"],
  dayDivisor: [1, 31, "Days in a pay month"], capMonths: [0, 600, "Highest gratuity in months of pay"], capAmount: [0, 1e12, "Highest gratuity amount"], leaveDays: [0, 366, "Leave days a year"],
};
/** Saved text over the start values of the country. `strict` = refuse a wrong number (a save), else fall back (a read). */
export function rulesOf(raw: unknown, regime: string, strict = false): BenefitRules {
  let own: Record<string, unknown>;
  try { own = typeof raw === "string" ? (raw.trim() ? JSON.parse(raw) : {}) : ((raw as Record<string, unknown>) || {}); } catch { own = {}; }
  const out = startRules(regime) as Record<string, unknown>;
  for (const [key, [min, max, name]] of Object.entries(LIMITS)) {
    if (own[key] === undefined || own[key] === null || own[key] === "") continue;
    const n = Number(own[key]);
    if (Number.isFinite(n) && n >= min && n <= max) out[key] = n;
    else if (strict) throw new Error(`${name}: enter ${min} to ${max}.`);
  }
  if (typeof own.wholeYears === "boolean") out.wholeYears = own.wholeYears;
  for (const key of ["gratuityPay", "leavePay"]) if (own[key] === "BASIC" || own[key] === "FULL") out[key] = own[key];
  if (own.leaveCount === "CALENDAR" || own.leaveCount === "WORKING") out.leaveCount = own.leaveCount;
  return out as BenefitRules;
}

export type LeaveKind = "ANNUAL" | "SICK" | "OTHER_PAID" | "UNPAID";
export const LEAVE_KINDS: Array<{ id: LeaveKind; name: string }> = [{ id: "ANNUAL", name: "Annual leave" }, { id: "SICK", name: "Sick leave" }, { id: "OTHER_PAID", name: "Other paid leave" }, { id: "UNPAID", name: "Unpaid leave" }];
export const leaveName = (k: string) => LEAVE_KINDS.find((x) => x.id === k)?.name || k;

const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;
export const daysBetween = (from: string, to: string) => (from && to && to >= from ? day(to) - day(from) + 1 : 0);
export function eachDay(from: string, to: string): string[] {
  return Array.from({ length: daysBetween(from, to) }, (_, i) => new Date((day(from) + i) * 86400000).toISOString().slice(0, 10));
}
const isFriday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 5;
export function leaveDaysOf(from: string, to: string, count: BenefitRules["leaveCount"], holidays: ReadonlySet<string>): number {
  const all = eachDay(from, to);
  return count === "CALENDAR" ? all.length : all.filter((d) => !isFriday(d) && !holidays.has(d)).length;
}
const two = (n: number) => Math.round(n * 100) / 100;

/** Calendar years between two days, with the part of the last year; unpaid days are taken off. */
export function serviceYears(join: string, last: string, unpaidDays = 0): number {
  const served = daysBetween(join, last) - Math.max(0, unpaidDays);
  if (!join || served <= 0) return 0;
  const end = new Date((day(join) + served) * 86400000).toISOString().slice(0, 10); // the day after the last counted day
  const [y, m, d] = join.split("-").map(Number);
  const birthday = (n: number) => new Date(Date.UTC(y + n, m - 1, Math.min(d, new Date(Date.UTC(y + n, m, 0)).getUTCDate()))).toISOString().slice(0, 10);
  let full = Number(end.slice(0, 4)) - y;
  while (full > 0 && birthday(full) > end) full -= 1;
  return full + (day(end) - day(birthday(full))) / (day(birthday(full + 1)) - day(birthday(full)));
}

export type Gratuity = { years: number; countedYears: number; days: number; dayPay: number; full: number; due: number; capped: boolean };
/** `full` = earned up to this day (used for the monthly provision); `due` = what the rules give when the person leaves on this day. */
export function gratuityFor(p: { join: string; last: string; unpaidDays?: number; basic: number; allowances: number }, r: BenefitRules): Gratuity {
  const years = serviceYears(p.join, p.last, p.unpaidDays), pay = r.gratuityPay === "FULL" ? p.basic + p.allowances : p.basic, dayPay = pay / r.dayDivisor;
  const earned = (n: number) => Math.min(n, r.firstYears) * r.firstDays + Math.max(0, n - r.firstYears) * r.laterDays;
  const limit = Math.min(r.capMonths > 0 ? pay * r.capMonths : Infinity, r.capAmount > 0 ? r.capAmount : Infinity);
  const counted = r.wholeYears ? Math.floor(years) + (years % 1 > 0.5 ? 1 : 0) : years;
  const days = earned(counted), sum = days * dayPay;
  return { years: two(years), countedYears: two(counted), days: two(days), dayPay: money(dayPay), full: money(Math.min(earned(years) * dayPay, limit)), due: years + 1e-9 >= r.minYears ? money(Math.min(sum, limit)) : 0, capped: sum > limit };
}

export type LeaveBalance = { earned: number; taken: number; left: number; pay: number };
/** Leave is earned evenly over the year from the joining day, or from the day after a typed opening balance. */
export function leaveFor(p: { join: string; until: string; unpaidDays?: number; perYear: number; opening: number; openingDate: string; taken: number; basic: number; allowances: number }, r: BenefitRules): LeaveBalance {
  const from = p.openingDate && p.openingDate >= p.join ? new Date((day(p.openingDate) + 1) * 86400000).toISOString().slice(0, 10) : p.join;
  const earned = two(p.perYear * serviceYears(from, p.until, p.unpaidDays));
  const left = two(p.opening + earned - p.taken), pay = r.leavePay === "FULL" ? p.basic + p.allowances : p.basic;
  return { earned, taken: two(p.taken), left, pay: money((left * pay) / 30) };
}
