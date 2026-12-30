import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { formatAmount } from "@/lib/amount-format";
import { localTodayISO } from "@/lib/utils";
import { getSettings } from "@/lib/server/helpers";
import { loadDueInvoiceDocs } from "@/lib/server/due-reports";
import { buildReminders, reminderMessage, type LastReminder, type ReminderRow } from "@/lib/payment-reminders";

/** Fix 936: payment reminders. The list is worked out from the open invoices; a person sends each message. The books are not touched. */
type Row = Record<string, unknown>;
const NO_RIGHT = "You do not have permission to see customer balances.";
async function readList(sql: Sql, only = ""): Promise<{ rows: Array<ReminderRow & { phone: string; email: string; message: string }>; company: string }> {
  const s = await getSettings(sql);
  if (!s.reminders_on) throw new Error("Payment reminders are switched off in Settings > Sales & purchases.");
  const last = new Map<string, LastReminder>();
  for (const r of await sql.query<Row>("select distinct on (customer_id) customer_id, channel, sent_by, sent_at from payment_reminders where ok = true order by customer_id, sent_at desc")) last.set(asStr(r.customer_id), { at: localTodayISO(new Date(r.sent_at as string)), channel: asStr(r.channel), by: asStr(r.sent_by) });
  const customers = new Map((await sql.query<Row>("select id, balance, phone1, email, no_reminders from customers")).map((c) => [asStr(c.id), c]));
  const docs = (await loadDueInvoiceDocs(sql)).filter((d) => !only || d.partyId === only);
  const rows = buildReminders(docs, {
    today: localTodayISO(), firstDays: Number(s.reminder_first_days), againDays: Number(s.reminder_again_days), last,
    off: new Set([...customers].filter(([, c]) => c.no_reminders === true).map(([id]) => id)), balances: new Map([...customers].map(([id, c]) => [id, asNum(c.balance)])),
  });
  const company = s.company_name || "SJMR Accounting", cash = (n: number) => `${s.currency || ""} ${formatAmount(n)}`.trim();
  return { company, rows: rows.map((r) => {
    const c = customers.get(r.customerId);
    return { ...r, phone: asStr(c?.phone1), email: asStr(c?.email), message: reminderMessage(asStr(s.reminder_text), r, company, cash) };
  }) };
}
async function requireReminderRight(sql: Sql, userId: string): Promise<Staff> {
  const staff = await requireModule(sql, userId, "customers", "view");
  if (!hasPerm(staff.permissions, "invoices", "view", staff.role)) throw new Error(NO_RIGHT);
  return staff;
}
const log = (sql: Sql, staff: Staff, row: ReminderRow, channel: string, body: string, ok = true, note = "") =>
  sql.query("insert into payment_reminders (id, customer_id, channel, amount, invoices, body, ok, note, sent_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [nid(), row.customerId, channel, row.total, row.invoices.length, body.slice(0, 4000), ok, note.slice(0, 300), staff.name]);

export const listReminders = createServerFn({ method: "GET", name: "payment-reminders.listReminders" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireReminderRight(sql, context.userId);
    const { rows } = await readList(sql);
    const history = await sql.query<Row>("select r.*, c.name as customer_name from payment_reminders r left join customers c on c.id = r.customer_id order by r.sent_at desc limit 100");
    return { rows, history: history.map((h) => ({ id: asStr(h.id), customer: asStr(h.customer_name), channel: asStr(h.channel), amount: asNum(h.amount), ok: h.ok === true, note: asStr(h.note), by: asStr(h.sent_by), at: new Date(h.sent_at as string).toISOString() })) };
  });

/** A person marks a reminder: the message was sent by hand, or the customer was called. */
export const noteReminder = createServerFn({ method: "POST", name: "payment-reminders.noteReminder" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; channel: string; note?: string; message?: string }) => ({ customerId: String(d?.customerId || "").slice(0, 100), channel: d?.channel === "MESSAGE" ? "MESSAGE" : "PHONE", message: String(d?.message || "").trim().slice(0, 4000), note: String(d?.note || "").trim().slice(0, 300) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireReminderRight(sql, context.userId);
    const [row] = (await readList(sql, data.customerId)).rows;
    if (!row) throw new Error("This customer has nothing overdue any more.");
    if (row.state === "off") throw new Error(`${row.name} gets no reminders. This is set on the customer.`);
    await log(sql, staff, row, data.channel, data.channel === "MESSAGE" ? data.message : "", true, data.note);
    await writeAudit(sql, staff, { action: "PAYMENT_REMINDER", entityType: "Customer", entityId: row.customerId, customerId: row.customerId, customerName: row.name, amount: row.total, notes: data.channel === "MESSAGE" ? "By message" : `By telephone${data.note ? `: ${data.note}` : ""}` });
    return { ok: true };
  });
