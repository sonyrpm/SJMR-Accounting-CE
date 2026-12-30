import { money } from "@/lib/money";

/** Fix 812: plain rules behind the phone (Android app) Petty cash screen and the phone dashboard buttons. No screen code here. */

const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** "Mon 14 Dec" for 2026-12-14; anything that is not a date comes back as it is. */
export function dayLabel(iso: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) : null;
  return d && !Number.isNaN(d.getTime()) ? DAY.format(d) : iso;
}

/** Why an entry cannot be changed, or "" when it can. The same rules as the PC row's Edit and Delete buttons. */
export function lockReason(r: { postId?: string; jvNo?: string; purchaseId?: string; billNumber?: string; cohSentAt?: string }, monthLocked: boolean): string {
  if (monthLocked) return "This month is posted and locked.";
  if (r.postId) return `Posted in ${r.jvNo || "a journal"}. Undo the post to change it.`;
  if (r.purchaseId) return `Paid by purchase bill${r.billNumber ? ` ${r.billNumber}` : ""}. Open the bill to change it.`;
  if (r.cohSentAt) return "Sent to COH Excel.";
  return "";
}

/** Sheet rows (oldest first) as days, newest day and newest entry first, each with its net (money in minus money out). */
export function dayGroups<R extends { date: string; kind: string; amount: number }>(rows: R[]): Array<{ date: string; rows: R[]; net: number }> {
  const days: Array<{ date: string; rows: R[]; net: number }> = [];
  for (const r of [...rows].reverse()) {
    let day = days.at(-1);
    if (!day || day.date !== r.date) { day = { date: r.date, rows: [], net: 0 }; days.push(day); }
    day.rows.push(r);
    day.net = money(day.net + (r.kind === "RECEIVED" ? r.amount : -r.amount));
  }
  return days;
}

/** Fix 813: the Petty cash and Expense entry dashboard quick buttons (switched on and off like the others) show only to users who may open them:
 *  both need Expense Entry in the licence, Journals on and Journals view; Petty cash also needs the Petty cash tick. Other buttons are not decided here. */
export function quickButtonAllowed(id: string, o: { expenseEntry: boolean; pettyCash: boolean }): boolean {
  if (id === "expense_entry") return o.expenseEntry;
  if (id === "petty_cash") return o.expenseEntry && o.pettyCash;
  return true;
}

type QuickGroup = { rememberAmounts: boolean; items: Array<{ code: string; amount: number; narration?: string }> };
/** Fix 813: a Quick expense button on the phone opens the Spent form directly. One account: that account, with its saved amount when the
 *  group keeps amounts. Several accounts that all keep an amount: the split is filled in. Otherwise null: the amounts are asked in Split by expense. */
export function quickStart(group: QuickGroup): null | { expense: string; amount: number; description: string; lines: Array<{ code: string; amount: number; calc: string; note?: string }> } {
  const items = group.items.filter((i) => i.code);
  if (items.length === 1) {
    const [i] = items;
    return { expense: i.code, amount: group.rememberAmounts && i.amount > 0 ? money(i.amount) : 0, description: i.narration?.trim() || "", lines: [] };
  }
  if (items.length > 1 && group.rememberAmounts && items.every((i) => i.amount > 0)) {
    const lines = items.map((i) => ({ code: i.code, amount: money(i.amount), calc: "", ...(i.narration?.trim() ? { note: i.narration.trim() } : {}) }));
    return { expense: items[0].code, amount: money(lines.reduce((sum, l) => sum + l.amount, 0)), description: "", lines };
  }
  return null;
}

/** Fix 814: a handover or cash return that can go to COH Excel and is not sent yet (the same rule as the COH button on the row). */
export function cohUnsent(r: { kind: string; postId?: string; voucherId?: string; fromAccount?: string; cohSentAt?: string }, cohOn: boolean): boolean {
  return cohOn && r.kind !== "PAID" && !r.postId && !!r.voucherId && !!r.fromAccount && !r.cohSentAt;
}

/** Fix 814: the line at the top of the phone sheet, or "" when every entry that can go is sent. */
export function cohUnsentText(count: number): string {
  return count > 0 ? `${count} ${count === 1 ? "handover is" : "handovers are"} not sent to COH Excel.` : "";
}

/**
 * Fix 844: the title of a phone card when no description was typed: the same wording as the printed statement (Fix 841),
 * so "Expense" and "Cash received" no longer hide what the entry is.
 */
export function cardTitle(r: { kind: string; description?: string; expenseLabel?: string; purchaseId?: string; billNumber?: string; lines?: unknown[] }): string {
  const typed = String(r.description || "").trim();
  if (typed) return typed;
  const label = String(r.expenseLabel || "").trim();
  if (r.kind === "RECEIVED") return label.startsWith("From ") ? `Cash received from ${label.slice(5)}` : "Cash received";
  if (r.kind === "RETURNED") return label.startsWith("Returned to ") ? `Cash returned to ${label.slice(12)}` : "Cash returned";
  if (r.purchaseId || r.billNumber) return r.billNumber ? `Purchase bill ${r.billNumber}` : "Purchase bill";
  const count = Array.isArray(r.lines) ? r.lines.length : 0;
  if (count > 1) return `Expenses · ${count} items`;
  return label.split(" · ")[0] || "Expense";
}

/** Fix 844: when the balance went below zero and stayed there to the end of the sheet, or null when it ends at zero or above. */
export function belowZeroSince(carried: number, rows: Array<{ date: string; time?: string; balance: number }>): { date: string; time: string } | "before" | null {
  const last = rows.length ? rows[rows.length - 1].balance : carried;
  if (!(last < 0)) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const before = i === 0 ? carried : rows[i - 1].balance;
    if (rows[i].balance < 0 && !(before < 0)) return { date: rows[i].date, time: rows[i].time || "" };
  }
  return "before";
}
