export type RepeatReminder = "none" | "daily" | "monthly" | "yearly";
export type ReminderPrefs = { popup: boolean; sound: boolean; showFinished: boolean; rows: number; upcomingDays: number };
export type ReminderRow = { id: string; title: string; note: string; dueAt: string; anchorWall: string; timeZone: string; repeat: RepeatReminder; done: boolean; version: number };
export const DEFAULT_REMINDER_PREFS: ReminderPrefs = { popup: true, sound: true, showFinished: true, rows: 6, upcomingDays: 7 };

export function reminderPrefs(raw: unknown): ReminderPrefs {
  let v: Partial<ReminderPrefs> = {};
  try { const parsed = typeof raw === "string" ? JSON.parse(raw) : raw; v = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { /* defaults */ }
  return { popup: v.popup !== false, sound: v.sound !== false, showFinished: v.showFinished == null ? true : v.showFinished === true, upcomingDays: Number.isFinite(Number(v.upcomingDays)) && v.upcomingDays != null ? Math.max(1, Math.min(365, Math.round(Number(v.upcomingDays)))) : 7, rows: Math.max(3, Math.min(12, Math.round(Number(v.rows) || 6))) };
}

export function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

export function validZone(zone: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }).format(); return true; } catch { return false; }
}

export function wallTime(value: number | string | Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value));
  const pick = (name: string) => parts.find(p => p.type === name)?.value || "";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}`;
}

export function wallToIso(wall: string, zone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall) || Number(wall.slice(11,13)) > 23 || Number(wall.slice(14,16)) > 59 || !validDate(wall.slice(0, 10)) || !validZone(zone)) throw new Error("Choose a valid date, time and time zone.");
  const wanted = Date.parse(wall + ":00Z");
  if (!Number.isFinite(wanted)) throw new Error("Choose a valid reminder time.");
  let guess = wanted;
  for (let n = 0; n < 5; n += 1) {
    const delta = wanted - Date.parse(wallTime(guess, zone) + ":00Z");
    if (!delta) return new Date(guess).toISOString();
    guess += delta;
  }
  throw new Error("That local time does not exist because the clocks change. Choose another time.");
}

export function shiftMonths(date: string, count: number): string {
  if (!validDate(date) || !Number.isInteger(count)) throw new Error("Invalid calendar date.");
  const [year, month, day] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

export function shiftDays(date: string, count: number): string {
  const d = new Date(date + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + count); return d.toISOString().slice(0, 10);
}

/** Always derive calendar recurrences from the original day, so Jan 31 and Feb 29 never drift. */
export function nextReminder(anchor: string, zone: string, repeat: RepeatReminder, after: string): string | null {
  if (repeat === "none") return null;
  const afterMs = Date.parse(after);
  if (!Number.isFinite(afterMs)) throw new Error("Invalid completion time.");
  const date = anchor.slice(0, 10), clock = anchor.slice(10);
  const localAfter = wallTime(afterMs, zone).slice(0, 10);
  const monthDiff = (Number(localAfter.slice(0, 4)) - Number(date.slice(0, 4))) * 12 + Number(localAfter.slice(5, 7)) - Number(date.slice(5, 7));
  let n = repeat === "daily" ? Math.max(1, Math.floor((Date.parse(localAfter) - Date.parse(date)) / 86400000)) : Math.max(1, Math.floor(monthDiff / (repeat === "yearly" ? 12 : 1)));
  for (let attempts = 0; attempts < 370; attempts += 1, n += 1) {
    const next = repeat === "daily" ? shiftDays(date, n) : shiftMonths(date, n * (repeat === "yearly" ? 12 : 1));
    let iso: string;
    try { iso = wallToIso(next + clock, zone); } catch { continue; }
    if (Date.parse(iso) > afterMs) return iso;
  }
  throw new Error("Could not calculate the next reminder.");
}

export function reminderCountdown(dueAt: string, now = Date.now()): string {
  const difference = Date.parse(dueAt) - now;
  const minutes = Math.max(1, Math.ceil(Math.abs(difference) / 60000));
  const amount = minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h` : minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  return difference <= 0 ? `Overdue ${amount}` : `In ${amount}`;
}

/** The horizon controls presentation only; overdue items always stay in the main list. */
export function groupReminders(rows: ReminderRow[], days: number, now = Date.now()) {
  const upcoming: ReminderRow[] = [], later: ReminderRow[] = [], recurring: ReminderRow[] = [];
  const cutoff = now + reminderPrefs({ upcomingDays: days }).upcomingDays * 86400000;
  for (const row of rows.filter(r => !r.done).sort((a,b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id))) {
    if (Date.parse(row.dueAt) <= cutoff) upcoming.push(row);
    else if (row.repeat === "none") later.push(row);
    else recurring.push(row);
  }
  return { upcoming, later, recurring };
}

export function compactReminderTime(value: string, zone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value)).replace(",", "");
}
