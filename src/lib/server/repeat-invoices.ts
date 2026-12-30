import { money } from "@/lib/money";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asDate, asNum, asStr, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { insideSave } from "@/lib/save-queue";
import { requireActiveStaff, requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { localTodayISO } from "@/lib/utils";
import { getSettings } from "@/lib/server/helpers";
import { invoiceCopySource, saveInvoice } from "@/lib/server/sales";
import { repeatTaxChoice } from "@/lib/server/tax-free";
import { cleanPayload, cleanUnit, dueDates, fillWords, isDay, nextDate, type RepeatPayload, type RepeatUnit } from "@/lib/repeat-invoices";

/** Fix 936: repeating invoices. A plan posts nothing. "Make" saves a normal invoice (numbers, stock, tax, credit limit, PIN questions) for one due date, once. */
type Row = Record<string, unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const day = (v: unknown) => (v ? asDate(v).slice(0, 10) : "");
async function needOn(sql: Sql) {
  if (!(await getSettings(sql)).repeat_invoices_on) throw new Error("Repeating invoices are switched off in Settings > Sales & purchases.");
}

export type RepeatPlan = {
  id: string; customerId: string; customerName: string; customerCode: string; title: string; every: number; unit: RepeatUnit; start: string; next: string; end: string; active: boolean; due: string[];
  payload: RepeatPayload; net: number; runs: Array<{ due: string; status: string; invoiceId: string; no: string; amount: number; gone: boolean }>;
};
const netOf = (p: RepeatPayload) => money(p.items.reduce((n, i) => n + i.quantity * i.unitPrice, 0) - p.discount);
function mapPlan(r: Row, today: string, runs: RepeatPlan["runs"]): RepeatPlan {
  const payload = JSON.parse(asStr(r.payload)) as RepeatPayload;
  const plan = { id: asStr(r.id), customerId: asStr(r.customer_id), customerName: asStr(r.customer_name), customerCode: asStr(r.customer_code), title: asStr(r.title), every: asNum(r.every_n) || 1, unit: cleanUnit(r.every_unit), start: day(r.start_date), next: day(r.next_date), end: day(r.end_date), active: r.is_active !== false, payload, net: netOf(payload), runs };
  return { ...plan, due: dueDates(plan, today) };
}

export const listRepeatInvoices = createServerFn({ method: "GET", name: "repeat-invoices.listRepeatInvoices" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ plans: RepeatPlan[]; today: string }> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    await needOn(sql);
    const today = localTodayISO();
    const rows = await sql.query<Row>("select p.*, c.name as customer_name, c.customer_code from repeat_invoices p left join customers c on c.id = p.customer_id order by p.is_active desc, p.next_date, lower(c.name) limit 2000");
    const runs = await sql.query<Row>(
      `select r.*, (r.invoice_id is not null and i.id is null) as gone from (select x.*, row_number() over (partition by plan_id order by due_date desc) as n from repeat_invoice_runs x) r
         left join invoices i on i.id = r.invoice_id where r.n <= 12 order by r.due_date desc`,
    );
    const by = new Map<string, RepeatPlan["runs"]>();
    for (const r of runs) by.set(asStr(r.plan_id), [...(by.get(asStr(r.plan_id)) || []), { due: day(r.due_date), status: asStr(r.status), invoiceId: asStr(r.invoice_id), no: asStr(r.invoice_no), amount: asNum(r.amount), gone: r.gone === true }]);
    return { plans: rows.map((r) => mapPlan(r, today, by.get(asStr(r.id)) || [])), today };
  });

/** How many invoices are due now (the line on the invoice list and the dashboard). */
export const repeatDueCount = createServerFn({ method: "GET", name: "repeat-invoices.repeatDueCount" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ due: number }> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    if (!hasPerm(staff.permissions, "invoices", "add", staff.role) || !(await getSettings(sql)).repeat_invoices_on) return { due: 0 };
    const today = localTodayISO();
    const rows = await sql.query<Row>("select *, '' as customer_name, '' as customer_code from repeat_invoices where is_active = true and next_date <= $1", [today]);
    return { due: rows.reduce((n, r) => n + mapPlan(r, today, []).due.length, 0) };
  });

/** What a new plan starts with: the lines of a saved invoice. */
export const repeatFromInvoice = createServerFn({ method: "GET", name: "repeat-invoices.repeatFromInvoice" })
  .middleware([authMiddleware])
  .validator((d: { invoiceId: string }) => ({ invoiceId: text(d?.invoiceId, 100) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "add");
    await needOn(sql);
    const src = await invoiceCopySource({ data: { id: data.invoiceId } });
    const [inv] = await sql.query<Row>("select invoice_date, notes, place_of_supply_id from invoices where id = $1", [data.invoiceId]);
    const payload = cleanPayload({ ...src, notes: asStr(inv?.notes), placeOfSupplyId: asStr(inv?.place_of_supply_id) });
    return { invoiceId: data.invoiceId, no: src.sourceNo, date: day(inv?.invoice_date), customerId: src.customerId, customerName: src.customerName, payload, net: netOf(payload) };
  });

export const saveRepeatInvoice = createServerFn({ method: "POST", name: "repeat-invoices.saveRepeatInvoice" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; customerId?: string; title?: string; every: number; unit: string; next: string; end?: string; active?: boolean; payload: unknown; sourceInvoiceId?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(), id = text(data.id, 100);
    const staff = await requireModule(sql, context.userId, "invoices", id ? "edit" : "add");
    await needOn(sql);
    const every = Number(data.every), unit = cleanUnit(data.unit), payload = cleanPayload(data.payload), end = text(data.end, 10);
    if (!Number.isInteger(every) || every < 1 || every > 36) throw new Error("Repeat every 1 to 36.");
    if (!isDay(data.next)) throw new Error("Choose the date of the next invoice.");
    if (end && (!isDay(end) || end < data.next)) throw new Error("The last date must be on or after the next invoice.");
    const customerId = text(data.customerId, 100), title = text(data.title, 120);
    return withTx(sql, async () => {
      const [old] = id ? await sql.query<Row>("select * from repeat_invoices where id = $1 for update", [id]) : [];
      if (id && !old) throw new Error("This plan was not found. Reload the page.");
      const [customer] = await sql.query<Row>("select name from customers where id = $1", [old ? asStr(old.customer_id) : customerId]);
      if (!customer) throw new Error("Choose a customer.");
      const key = id || nid();
      if (old) {
        const [made] = await sql.query<Row>("select max(due_date)::text as d from repeat_invoice_runs where plan_id = $1", [id]);
        if (made?.d && data.next <= day(made.d)) throw new Error(`The invoice of ${day(made.d).split("-").reverse().join("/")} is already made. The next one must be later.`);
        // the same rhythm keeps its first date, so the 31st stays the 31st
        const same = day(old.next_date) === data.next && asNum(old.every_n) === every && cleanUnit(old.every_unit) === unit;
        await sql.query("update repeat_invoices set title = $2, payload = $3, every_n = $4, every_unit = $5, start_date = $6, next_date = $7, end_date = $8, is_active = $9, updated_at = now() where id = $1", [id, title, JSON.stringify(payload), every, unit, same ? day(old.start_date) : data.next, data.next, end || null, data.active !== false]);
      } else {
        await sql.query("insert into repeat_invoices (id, customer_id, title, payload, every_n, every_unit, start_date, next_date, end_date, source_invoice_id, created_by) values ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10)", [key, customerId, title, JSON.stringify(payload), every, unit, data.next, end || null, text(data.sourceInvoiceId, 100) || null, staff.name]);
      }
      await writeAudit(sql, staff, { action: old ? "REPEAT_INVOICE_CHANGED" : "REPEAT_INVOICE_ADDED", entityType: "RepeatInvoice", entityId: key, entityNo: title || asStr(customer.name), customerId: old ? asStr(old.customer_id) : customerId, customerName: asStr(customer.name), notes: `Every ${every} ${unit.toLowerCase()}, next ${data.next}${data.active === false ? ", stopped" : ""}` });
      return { id: key };
    });
  });

export const deleteRepeatInvoice = createServerFn({ method: "POST", name: "repeat-invoices.deleteRepeatInvoice" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => ({ id: text(d?.id, 100) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "delete");
    return withTx(sql, async () => {
      const [old] = await sql.query<Row>("select p.*, c.name as customer_name from repeat_invoices p left join customers c on c.id = p.customer_id where p.id = $1", [data.id]);
      if (!old) throw new Error("This plan was not found. Reload the page.");
      await sql.query("delete from repeat_invoice_runs where plan_id = $1", [data.id]);
      await sql.query("delete from repeat_invoices where id = $1", [data.id]);
      await writeAudit(sql, staff, { action: "REPEAT_INVOICE_DELETED", entityType: "RepeatInvoice", entityId: data.id, entityNo: asStr(old.title) || asStr(old.customer_name), customerName: asStr(old.customer_name), notes: "The invoices it made stay" });
      return { ok: true };
    });
  });

/** One due date: make its invoice, or leave it out. The plan row is locked, so two people never make the same one. */
export const makeRepeatInvoice = createServerFn({ method: "POST", name: "repeat-invoices.makeRepeatInvoice" })
  .middleware([authMiddleware])
  .validator((d: { id: string; due: string; date?: string; skip?: boolean; creditLimitOk?: unknown; filedPeriodPin?: unknown; einvoiceVatConfirm?: unknown }) => d)
  .handler(async ({ data, context }): Promise<{ id: string; invoiceNo: string }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "add");
    await needOn(sql);
    const today = localTodayISO();
    return withTx(sql, async () => {
      const [r] = await sql.query<Row>("select p.*, c.name as customer_name, c.customer_code from repeat_invoices p left join customers c on c.id = p.customer_id where p.id = $1 for update of p", [text(data.id, 100)]);
      if (!r) throw new Error("This plan was not found. Reload the page.");
      const plan = mapPlan(r, today, []);
      if (plan.due[0] !== data.due) throw new Error(plan.due.length ? "Make the oldest due invoice of this plan first." : "This invoice is already made, or it is not due yet. Reload the page.");
      const date = data.date && isDay(data.date) ? data.date : data.due;
      if (date > today) throw new Error("The invoice date cannot be after today.");
      let made = { id: "", invoiceNo: "" }, amount = 0;
      if (data.skip !== true) {
        const words = (t: string) => fillWords(t, data.due, plan.every, plan.unit), p = plan.payload;
        const tax = await repeatTaxChoice(sql, plan.customerId, date, { taxRateId: p.taxRateId || "", vatKind: p.vatKind || "" }); // Fix 956
        const saved = await insideSave(() => saveInvoice({ data: {
          customerId: plan.customerId, invoiceDate: date, paymentMethod: "CREDIT", cashAccount: "", discount: p.discount, taxRateId: tax.taxRateId, vatKind: tax.vatKind, terms: p.terms, paymentTerms: p.paymentTerms, salesPerson: p.salesPerson,
          notes: words(p.notes), ...(p.placeOfSupplyId ? { placeOfSupplyId: p.placeOfSupplyId } : {}), items: p.items.map((i) => ({ ...i, description: words(i.description), extraDesc: words(i.extraDesc || "") })),
          creditLimitOk: data.creditLimitOk, filedPeriodPin: data.filedPeriodPin, einvoiceVatConfirm: data.einvoiceVatConfirm,
        } }));
        made = { id: asStr(saved.id), invoiceNo: asStr(saved.invoiceNo) };
        amount = asNum((await sql.query<Row>("select total_amount from invoices where id = $1", [made.id]))[0]?.total_amount);
      }
      await sql.query("insert into repeat_invoice_runs (id, plan_id, due_date, status, invoice_id, invoice_no, amount, made_by) values ($1, $2, $3, $4, $5, $6, $7, $8)", [nid(), plan.id, data.due, data.skip === true ? "SKIPPED" : "MADE", made.id || null, made.invoiceNo, amount, staff.name]);
      const next = nextDate(plan.start, plan.every, plan.unit, data.due);
      await sql.query("update repeat_invoices set next_date = $2, is_active = $3, updated_at = now() where id = $1", [plan.id, next, !(plan.end && next > plan.end)]);
      await writeAudit(sql, staff, { action: data.skip === true ? "REPEAT_INVOICE_SKIPPED" : "REPEAT_INVOICE_MADE", entityType: "RepeatInvoice", entityId: plan.id, entityNo: made.invoiceNo || plan.title || plan.customerName, customerId: plan.customerId, customerName: plan.customerName, amount, notes: `Due ${data.due}` });
      return made;
    });
  });
