/** Fix 936: payment reminders. A person looks at the list and presses Send; nothing goes out by itself. */
export type ReminderDoc = { partyId: string; partyCode: string; partyName: string; number: string; date: string; dueDate: string | null; outstanding: number };
export type LastReminder = { at: string; channel: string; by: string };
export type ReminderRow = {
  customerId: string; code: string; name: string; total: number; oldestDays: number; invoices: Array<{ no: string; due: string; amount: number; days: number }>;
  last: LastReminder | null;
  /** ready = may be reminded now; waiting = reminded a short time ago; off = the customer gets no reminders */
  state: "ready" | "waiting" | "off";
};
export const REMINDER_TEXT_MAX = 1500;
export const DEFAULT_REMINDER_TEXT = `Dear {customer},

This is a friendly reminder that {total} is overdue on your account:

{list}

Please arrange the payment. If you have already paid, please ignore this message.

Thank you,
{company}`;
export const REMINDER_WORDS = ["customer", "total", "count", "oldest", "list", "company"] as const;

export function reminderDays(value: unknown, start: number, min: number): number {
  const n = Number(value);
  return value === null || value === undefined || value === "" || !Number.isInteger(n) || n < min || n > 365 ? start : n;
}
const gap = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const cents = (n: number) => Math.round(n * 1000) / 1000;

/** Customers with overdue invoices, the largest first. `balances`: what the customer owes in all, so an unused receipt stops a wrong reminder. */
export function buildReminders(docs: ReminderDoc[], opts: { today: string; firstDays: number; againDays: number; last: Map<string, LastReminder>; off: Set<string>; balances: Map<string, number> }): ReminderRow[] {
  const by = new Map<string, ReminderRow>();
  for (const d of docs) {
    const due = d.dueDate || d.date, days = gap(due, opts.today);
    if (d.outstanding <= 0.004 || days < opts.firstDays) continue;
    const row = by.get(d.partyId) || { customerId: d.partyId, code: d.partyCode, name: d.partyName, total: 0, oldestDays: 0, invoices: [], last: opts.last.get(d.partyId) || null, state: "ready" as const };
    row.invoices.push({ no: d.number, due, amount: cents(d.outstanding), days });
    row.total = cents(row.total + d.outstanding);
    row.oldestDays = Math.max(row.oldestDays, days);
    by.set(d.partyId, row);
  }
  const rows: ReminderRow[] = [];
  for (const row of by.values()) {
    const owes = opts.balances.get(row.customerId);
    if (owes !== undefined) { if (owes <= 0.004) continue; row.total = cents(Math.min(row.total, owes)); }
    row.invoices.sort((a, b) => b.days - a.days || a.no.localeCompare(b.no));
    row.state = opts.off.has(row.customerId) ? "off" : row.last && gap(row.last.at.slice(0, 10), opts.today) < opts.againDays ? "waiting" : "ready";
    rows.push(row);
  }
  return rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

export function reminderMessage(template: string, row: Pick<ReminderRow, "name" | "total" | "oldestDays" | "invoices">, company: string, cash: (n: number) => string): string {
  const shown = row.invoices.slice(0, 15), rest = row.invoices.length - shown.length;
  const list = shown.map((i) => `${i.no} · due ${i.due.split("-").reverse().join("/")} · ${cash(i.amount)}`).join("\n") + (rest ? `\nand ${rest} more` : "");
  const words: Record<string, string> = { customer: row.name, total: cash(row.total), count: String(row.invoices.length), oldest: `${row.oldestDays} days`, list, company };
  return (template.trim() || DEFAULT_REMINDER_TEXT).replace(/\{(\w+)\}/g, (all, key: string) => words[key.toLowerCase()] ?? all).trim();
}
