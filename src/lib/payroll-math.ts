import { money } from "./money.ts";

export type DayType = "normal" | "friday_off" | "holiday" | "leave_paid" | "leave_unpaid" | "absent";

export function parseTimeMinutes(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutesClock(total: number): string {
  const n = ((Math.round(total) % 1440) + 1440) % 1440;
  const hh = Math.floor(n / 60);
  const mm = n % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/** Convert minutes → decimal hours only at the last step. */
export function minutesToHours(mins: number): number {
  return money(Math.round(mins) / 60);
}

export function hoursToMinutes(hours: number): number {
  return Math.round(Number(hours || 0) * 60);
}

export function durationMinutes(from: string | null | undefined, to: string | null | undefined): number {
  const a = parseTimeMinutes(from);
  const b = parseTimeMinutes(to);
  if (a == null || b == null) return 0;
  let out = b;
  if (out < a) out += 1440;
  return Math.max(0, out - a);
}

export function calcWorkedMinutes(opts: {
  timeIn?: string | null;
  timeOut?: string | null;
  restFrom?: string | null;
  restTo?: string | null;
  noRest?: boolean;
  deductionMinutes?: number;
}): number {
  const inn = parseTimeMinutes(opts.timeIn);
  const out0 = parseTimeMinutes(opts.timeOut);
  if (inn == null || out0 == null) return 0;
  let out = out0;
  if (out < inn) out += 1440;
  const breakM = opts.noRest ? 0 : durationMinutes(opts.restFrom, opts.restTo);
  const ded = Math.max(0, Math.round(opts.deductionMinutes || 0));
  return Math.max(0, out - inn - breakM - ded);
}

export function calcOvertimeMinutes(workedMinutes: number, normalMinutes: number, dayType: DayType, noOvertime = false): number {
  if (noOvertime) return 0;
  if (dayType === "leave_paid" || dayType === "leave_unpaid" || dayType === "absent") return 0;
  if (dayType === "holiday" || dayType === "friday_off") return Math.max(0, Math.round(workedMinutes));
  return Math.max(0, Math.round(workedMinutes) - Math.round(normalMinutes));
}

export function countsTowardPayableDays(dayType: DayType): boolean {
  return dayType === "normal" || dayType === "friday_off" || dayType === "holiday" || dayType === "leave_paid";
}

export function countsAsWorkDay(dayType: DayType, hasAttendance: boolean): boolean {
  if (dayType === "leave_paid") return true;
  if (dayType === "leave_unpaid" || dayType === "absent") return false;
  if ((dayType === "friday_off" || dayType === "holiday") && !hasAttendance) return false;
  return hasAttendance;
}

export function weekdayName(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dt.getUTCDay()];
}

export function isFriday(isoDate: string): boolean {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return dt.getUTCDay() === 5;
}

export function defaultRemarks(dayType: DayType, holidayName?: string): string {
  if (dayType === "friday_off") return "FRIDAY";
  if (dayType === "holiday") return holidayName || "Holiday";
  if (dayType === "leave_paid") return "Paid leave";
  if (dayType === "leave_unpaid") return "Unpaid leave";
  if (dayType === "absent") return "Absent";
  return "";
}

export function calcTimesheetDay(input: {
  timeIn?: string | null;
  timeOut?: string | null;
  restFrom?: string | null;
  restTo?: string | null;
  noRest?: boolean;
  deductionHours?: number;
  normalHours?: number;
  dayType?: string;
  noOvertime?: boolean;
}): { workedMinutes: number; overtimeMinutes: number; workedHours: number; overtimeHours: number } {
  const dayType = (input.dayType || "normal") as DayType;
  const needsTimes = dayType === "normal" || Boolean(input.timeIn && input.timeOut);
  const worked = needsTimes
    ? calcWorkedMinutes({
        timeIn: input.timeIn,
        timeOut: input.timeOut,
        restFrom: input.restFrom,
        restTo: input.restTo,
        noRest: Boolean(input.noRest),
        deductionMinutes: hoursToMinutes(input.deductionHours || 0),
      })
    : 0;
  const normal = hoursToMinutes(input.normalHours ?? 9);
  const ot = calcOvertimeMinutes(worked, normal, dayType, Boolean(input.noOvertime));
  return {
    workedMinutes: worked,
    overtimeMinutes: ot,
    overtimeHours: minutesToHours(ot),
    workedHours: minutesToHours(worked),
  };
}

export function isCopyExcludedDay(dayType: DayType): boolean {
  return dayType === "friday_off" || dayType === "holiday";
}

export function isExpectedWorkDay(dayType: DayType): boolean {
  return dayType !== "friday_off" && dayType !== "holiday";
}

export function isPresentOnDay(d: { dayType: DayType; timeIn?: string | null; timeOut?: string | null }): boolean {
  if (d.dayType === "leave_paid") return true;
  if (d.dayType === "leave_unpaid" || d.dayType === "absent") return false;
  return Boolean(d.timeIn && d.timeOut);
}

/** The days are every calendar day of one month (first to last, none missing). Only then can a month count as 30 salary days. */
export function coversFullMonth(days: Array<{ date: string }>): boolean {
  if (!days.length) return false;
  const month = days[0].date.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) return false;
  if (!days.every((d) => d.date.slice(0, 7) === month)) return false;
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const length = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const seen = new Set(days.map((d) => d.date.slice(0, 10)));
  return seen.size === length && days.length === length;
}

/** Full month attendance (every expected work day present) counts as 30 salary days; a part of a month never does. */
export function timesheetWorkedDays(
  days: Array<{ date: string; dayType: DayType; timeIn?: string | null; timeOut?: string | null }>,
): { workDays: number; payableDays: number } {
  const workDays = days.filter((d) => countsAsWorkDay(d.dayType, Boolean(d.timeIn && d.timeOut))).length;
  const payableRaw = Math.min(30, days.filter((d) => countsTowardPayableDays(d.dayType)).length);
  const hasAbsence = days.some((d) => d.dayType === "absent" || d.dayType === "leave_unpaid");
  const expected = days.filter((d) => isExpectedWorkDay(d.dayType));
  const allPresent = expected.length > 0 && expected.every((d) => isPresentOnDay(d));
  const fullMonth = coversFullMonth(days);
  if (fullMonth && !hasAbsence && allPresent) return { workDays: 30, payableDays: 30 };
  const allFeb = days.length > 0 && days.every((d) => d.date.slice(5, 7) === "02");
  if (fullMonth && allFeb && allPresent) return { workDays: 30, payableDays: 30 };
  return { workDays, payableDays: payableRaw };
}

export function assertWorkedDays(n: number) {
  if (!Number.isFinite(n) || n < 0) throw new Error("Worked Days cannot be negative.");
  if (n > 30) throw new Error("Worked Days cannot exceed 30. A full month is always 30, even in a 31-day calendar month.");
}

export function computePayrollLine(input: {
  basicSalary: number;
  otherAllowances: number;
  workedDays: number;
  otRate: number;
  otHours: number;
  bonus: number;
  deduction1Amount: number;
  deduction2Amount: number;
}) {
  assertWorkedDays(Number(input.workedDays));
  const workedDays = money(input.workedDays);
  const basic = money(input.basicSalary);
  const allow = money(input.otherAllowances);
  const otRate = money(input.otRate);
  const otHours = money(input.otHours);
  const bonus = money(input.bonus);
  const d1 = money(input.deduction1Amount);
  const d2 = money(input.deduction2Amount);
  const otAmount = money(otRate * otHours);
  const monthly = money(basic + allow);
  const basePay = workedDays >= 29.995 ? monthly : money((monthly / 30) * workedDays);
  const gross = money(basePay + otAmount + bonus);
  const finalSalary = money(gross - d1 - d2);
  return { workedDays, otAmount, basePay, gross, finalSalary, monthly };
}
