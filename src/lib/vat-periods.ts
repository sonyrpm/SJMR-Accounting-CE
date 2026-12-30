import { shiftDays, shiftMonths, validDate, wallTime } from "./dashboard-reminders.ts";
export type VatPeriod = { from: string; to: string; due: string; key: string };
export type VatPeriodConfig = { auto: boolean; anchorFrom: string; months: number; currentFrom: string; currentTo: string; previousFrom: string; previousTo: string; dueDays: number; reminderDays: number; reminders: boolean; /** Fix 913: a finished period makes room for the next one at once, before the calendar does. */ moveWhenPaid: boolean; dueOverrides: Record<string, string> };

export function defaultVatPeriods(today = wallTime(Date.now(), "Asia/Dubai").slice(0, 10)): VatPeriodConfig {
  const month = Number(today.slice(5, 7));
  const from = `${today.slice(0, 4)}-${String(Math.floor((month - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  return { auto: true, anchorFrom: from, months: 3, currentFrom: from, currentTo: shiftDays(shiftMonths(from, 3), -1), previousFrom: shiftMonths(from, -3), previousTo: shiftDays(from, -1), dueDays: 28, reminderDays: 7, reminders: false, moveWhenPaid: true, dueOverrides: {} };
}

export function vatPeriodConfig(raw: unknown, today?: string): VatPeriodConfig {
  const base = defaultVatPeriods(today);
  let v: Partial<VatPeriodConfig> = {};
  try { const parsed = typeof raw === "string" ? JSON.parse(raw) : raw; v = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { /* defaults */ }
  const date = (x: unknown, fallback: string) => typeof x === "string" && validDate(x) ? x : fallback;
  const dueOverrides: Record<string, string> = {};
  if (v.dueOverrides && typeof v.dueOverrides === "object") for (const [key, value] of Object.entries(v.dueOverrides).slice(0, 240)) if (/^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(key) && validDate(String(value))) dueOverrides[key] = String(value);
  const number = (x: unknown, fallback: number) => x != null && x !== "" && Number.isFinite(Number(x)) ? Math.round(Number(x)) : fallback;
  return { auto: v.auto !== false, anchorFrom: date(v.anchorFrom, base.anchorFrom), months: Math.min(12, Math.max(1, number(v.months, 3))), currentFrom: date(v.currentFrom, base.currentFrom), currentTo: date(v.currentTo, base.currentTo), previousFrom: date(v.previousFrom, base.previousFrom), previousTo: date(v.previousTo, base.previousTo), dueDays: Math.max(0, Math.min(90, number(v.dueDays, 28))), reminderDays: Math.max(0, Math.min(30, number(v.reminderDays, 7))), moveWhenPaid: v.moveWhenPaid !== false, reminders: v.reminders === true, dueOverrides };
}

export function period(config: VatPeriodConfig, from: string, to: string): VatPeriod {
  const key = `${from}_${to}`;
  return { from, to, key, due: config.dueOverrides[key] || shiftDays(to, config.dueDays) };
}

export function quarterPeriods(config: VatPeriodConfig, today: string): { current: VatPeriod; previous: VatPeriod } {
  if (!validDate(today)) throw new Error("Invalid current date.");
  if (!config.auto) {
    if (config.currentFrom > config.currentTo || config.previousFrom > config.previousTo || config.previousTo >= config.currentFrom) throw new Error("VAT periods must be ordered and must not overlap.");
    return { current: period(config, config.currentFrom, config.currentTo), previous: period(config, config.previousFrom, config.previousTo) };
  }
  if (!config.anchorFrom.endsWith("-01")) throw new Error("Automatic VAT periods must start on the first day of a month. Use manual dates for an irregular period.");
  const months = (Number(today.slice(0, 4)) - Number(config.anchorFrom.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(config.anchorFrom.slice(5, 7));
  const offset = Math.floor(months / config.months) * config.months;
  const from = shiftMonths(config.anchorFrom, offset);
  return { current: period(config, from, shiftDays(shiftMonths(from, config.months), -1)), previous: period(config, shiftMonths(from, -config.months), shiftDays(from, -1)) };
}

/** Fix 913: the pair after this one, in the same pattern (same number of months, same days to file). */
export function nextPeriods(config: VatPeriodConfig, now: { current: VatPeriod }): { current: VatPeriod; previous: VatPeriod } {
  const from = shiftDays(now.current.to, 1);
  return { previous: now.current, current: period(config, from, shiftDays(shiftMonths(from, config.months), -1)) };
}

/** Keep missed filings visible after rollover instead of forgetting anything older than the previous card. */
export function pendingPeriods(config: VatPeriodConfig, today: string): VatPeriod[] {
  const p = quarterPeriods(config, today);
  if (!config.auto) return [p.previous, p.current].filter(x => x.to < today);
  const result: VatPeriod[] = [];
  let from = shiftMonths(config.anchorFrom, -config.months);
  for (let n = 0; n < 240; n += 1) {
    const end = shiftDays(shiftMonths(from, config.months), -1);
    if (end >= today) break;
    result.push(period(config, from, end));
    from = shiftMonths(from, config.months);
  }
  if (from < p.current.from) throw new Error("VAT period anchor is too far in the past. Review the period settings.");
  return result;
}
