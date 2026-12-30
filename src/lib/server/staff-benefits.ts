import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asDate, asNum, asStr, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { money, moneyHalfUnit } from "@/lib/money";
import { hasPerm } from "@/lib/permissions";
import { requireModule, writeAudit } from "@/lib/staff";
import { assertYearOpen } from "@/lib/year-open";
import { localTodayISO } from "@/lib/utils";
import { activeRegime } from "@/lib/tax/meta";
import { ensurePayrollAccounts, ensurePayrollSchema } from "@/lib/payroll-schema";
import { AC, ensureLiveVoucherColumns, LIVE_VOUCHER_SQL, postJournalEntry, reverseJournalBySource, type JournalLineInput } from "@/lib/journal";
import { getSettings } from "@/lib/server/helpers";
import { requireHiSec } from "@/lib/server/hi-sec";
import { moneyAccountKind } from "@/lib/server/cash-details";
import { isDay } from "@/lib/repeat-invoices";
import { daysBetween, eachDay, gratuityFor, LEAVE_KINDS, leaveDaysOf, leaveFor, leaveName, rulesOf, type BenefitRules, type Gratuity, type LeaveBalance, type LeaveKind } from "@/lib/staff-benefits";

/**
 * Fix 936: leave and end-of-service gratuity. Leave days are written into the timesheet. The month provision brings the two payable accounts to the
 * amount the company owes on that day (one journal). A final settlement pays a person who leaves; it can be taken back with the Hi-Sec PIN.
 */
type Row = Record<string, unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const day = (v: unknown) => (v ? asDate(v).slice(0, 10) : "");
const dmy = (d: string) => d.split("-").reverse().join("/");

async function rulesNow(sql: Sql): Promise<BenefitRules> {
  const s = await getSettings(sql);
  if (!s.staff_benefits_on) throw new Error("Leave and gratuity are switched off in Settings > Leave & gratuity.");
  await ensurePayrollSchema(sql);
  return rulesOf(s.staff_benefits, activeRegime());
}

type Booked = { gratuity: number; leave: number };
export type StaffRow = {
  id: string; code: string; name: string; designation: string; join: string; active: boolean; left: string; basic: number; allowances: number;
  perYear: number; ownDays: number | null; opening: number; openingDate: string; leave: LeaveBalance; gratuity: Gratuity; advances: number; salaryOpen: number; booked: Booked;
};
const NO_BOOK: Booked = { gratuity: 0, leave: 0 };

async function lastProvision(sql: Sql): Promise<{ id: string; upTo: string; people: Record<string, Booked> } | null> {
  const [r] = await sql.query<Row>("select * from staff_provisions where status = 'POSTED' order by up_to desc, created_at desc limit 1");
  if (!r) return null;
  const list = JSON.parse(asStr(r.report) || "[]") as Array<{ id: string } & Booked>;
  return { id: asStr(r.id), upTo: day(r.up_to), people: Object.fromEntries(list.map((x) => [x.id, { gratuity: x.gratuity, leave: x.leave }])) };
}

/** Everybody with their figures on one day. A person who was settled is not counted any more. */
async function readStaff(sql: Sql, rules: BenefitRules, until: string, only = ""): Promise<StaffRow[]> {
  const people = await sql.query<Row>(`select * from employees ${only ? "where id = $1" : ""} order by employee_code`, only ? [only] : []);
  const sum = async (q: string, args: unknown[] = [until]) => new Map((await sql.query<Row>(q, args)).map((r) => [asStr(r.employee_id), asNum(r.n)]));
  const unpaidAll = await sum("select t.employee_id, count(*)::int as n from employee_timesheets t where t.day_type in ('leave_unpaid', 'absent') and t.work_date <= $1 group by t.employee_id");
  const unpaidLater = await sum("select t.employee_id, count(*)::int as n from employee_timesheets t join employees e on e.id = t.employee_id where t.day_type in ('leave_unpaid', 'absent') and t.work_date <= $1 and t.work_date > e.leave_opening_date group by t.employee_id");
  const taken = await sum("select l.employee_id, sum(l.days)::float8 as n from employee_leaves l join employees e on e.id = l.employee_id where l.kind = 'ANNUAL' and l.from_date <= $1 and (e.leave_opening_date is null or l.from_date > e.leave_opening_date) group by l.employee_id");
  const advances = await sum(
    `select a.employee_id, sum(a.amount - coalesce((select sum(r.amount_recovered) from advance_recoveries r where r.employee_advance_id = a.id), 0) - coalesce((select sum(s.amount) from employee_settlement_recoveries s where s.employee_advance_id = a.id), 0))::float8 as n
       from employee_advances a where a.posting_status = 'posted' group by a.employee_id`, []);
  const salary = await sum(
    `select e.id as employee_id, (coalesce((select sum(l.final_salary) from payroll_run_lines l join payroll_runs r on r.id = l.payroll_run_id where l.employee_id = e.id and r.status = 'posted'), 0) - coalesce((select sum(p.amount) from employee_payments p where p.employee_id = e.id), 0))::float8 as n from employees e`, []);
  const settled = new Set((await sql.query<Row>("select employee_id from employee_settlements")).map((r) => asStr(r.employee_id)));
  const last = await lastProvision(sql);
  return people.map((e) => {
    const id = asStr(e.id), join = day(e.join_date), basic = asNum(e.basic_salary), allowances = asNum(e.other_allowances), openingDate = day(e.leave_opening_date);
    const ownDays = e.leave_days == null ? null : asNum(e.leave_days), perYear = ownDays ?? rules.leaveDays, end = day(e.left_date) || until;
    return {
      id, code: asStr(e.employee_code), name: asStr(e.name), designation: asStr(e.designation), join, active: asStr(e.status) !== "inactive", left: settled.has(id) ? day(e.left_date) : "", basic, allowances, perYear, ownDays,
      opening: asNum(e.leave_opening), openingDate,
      leave: leaveFor({ join, until: end, unpaidDays: (openingDate ? unpaidLater : unpaidAll).get(id), perYear, opening: asNum(e.leave_opening), openingDate, taken: taken.get(id) || 0, basic, allowances }, rules),
      gratuity: gratuityFor({ join, last: end, unpaidDays: unpaidAll.get(id), basic, allowances }, rules),
      advances: money(advances.get(id) || 0), salaryOpen: money(salary.get(id) || 0), booked: settled.has(id) ? NO_BOOK : last?.people[id] || NO_BOOK,
    };
  });
}

export type LeaveEntry = { id: string; employeeId: string; name: string; kind: LeaveKind; from: string; to: string; days: number; note: string };
export type Settlement = { id: string; employeeId: string; name: string; code: string; lastDay: string; payDate: string; gratuity: number; leavePay: number; net: number; report: SettlementReport };
export type SettlementReport = { gratuity: Gratuity; leaveDays: number; leavePay: number; added: number; addedFor: string; taken: number; takenFor: string; advances: number; join: string; basic: number; allowances: number; by: string; account: string };

export const staffBenefits = createServerFn({ method: "GET", name: "staff-benefits.staffBenefits" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "view");
    const rules = await rulesNow(sql), today = localTodayISO();
    const people = await readStaff(sql, rules, today), names = new Map(people.map((p) => [p.id, p]));
    const leaves = (await sql.query<Row>("select * from employee_leaves order by from_date desc, created_at desc limit 500")).map((l): LeaveEntry => ({ id: asStr(l.id), employeeId: asStr(l.employee_id), name: names.get(asStr(l.employee_id))?.name || "", kind: asStr(l.kind) as LeaveKind, from: day(l.from_date), to: day(l.to_date), days: asNum(l.days), note: asStr(l.note) }));
    const provisions = (await sql.query<Row>("select * from staff_provisions where status = 'POSTED' order by up_to desc limit 60")).map((p, i) => ({ id: asStr(p.id), upTo: day(p.up_to), gratuity: asNum(p.gratuity), leave: asNum(p.leave_pay), by: asStr(p.created_by), last: i === 0 }));
    const settlements = (await sql.query<Row>("select * from employee_settlements order by last_day desc limit 300")).map((s): Settlement => ({ id: asStr(s.id), employeeId: asStr(s.employee_id), name: names.get(asStr(s.employee_id))?.name || "", code: names.get(asStr(s.employee_id))?.code || "", lastDay: day(s.last_day), payDate: day(s.pay_date), gratuity: asNum(s.gratuity), leavePay: asNum(s.leave_pay), net: asNum(s.net), report: JSON.parse(asStr(s.report) || "{}") }));
    const accounts = (await sql.query<Row>("select * from accounts where is_active = true and upper(type) = 'ASSET' order by code")).filter((a) => asStr(a.account_kind) !== "heading" && moneyAccountKind(a) !== "").map((a) => ({ code: asStr(a.code), name: asStr(a.name) }));
    const may = (m: "payroll" | "timesheets" | "employees", a: "add" | "edit" | "delete") => hasPerm(staff.permissions, m, a, staff.role);
    return { today, rules, people, leaves, provisions, settlements, accounts, rights: { leave: may("timesheets", "edit"), post: may("payroll", "add"), undo: may("payroll", "delete"), person: may("employees", "edit") } };
  });

/** Leave days a year and the opening balance of one person. */
export const saveLeaveTerms = createServerFn({ method: "POST", name: "staff-benefits.saveLeaveTerms" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; days: unknown; opening: unknown; openingDate: string; join?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "employees", "edit");
    await rulesNow(sql);
    const days = String(data.days ?? "").trim() === "" ? null : Number(data.days), opening = Number(data.opening || 0), date = text(data.openingDate, 10), join = text(data.join, 10);
    if (days !== null && (!Number.isFinite(days) || days < 0 || days > 366)) throw new Error("Leave days a year: enter 0 to 366, or leave it empty.");
    if (!Number.isFinite(opening) || Math.abs(opening) > 1000) throw new Error("Enter the opening leave days.");
    if (date && !isDay(date)) throw new Error("Choose the date of the opening balance.");
    if (opening && !date) throw new Error("An opening balance needs its date.");
    if (join && !isDay(join)) throw new Error("Choose the joining date.");
    return withTx(sql, async () => {
      const [e] = await sql.query<Row>("select employee_code, name, join_date from employees where id = $1 for update", [data.employeeId]);
      if (!e) throw new Error("Employee not found");
      await sql.query("update employees set leave_days = $2, leave_opening = $3, leave_opening_date = $4, join_date = $5, updated_at = now() where id = $1", [data.employeeId, days, Math.round(opening * 100) / 100, date || null, join || day(e.join_date) || null]);
      await writeAudit(sql, staff, { action: "LEAVE_TERMS", entityType: "Employee", entityId: data.employeeId, entityNo: asStr(e.employee_code), customerName: asStr(e.name), notes: `Leave ${days ?? "as the company"} days a year, opening ${opening}${date ? ` on ${date}` : ""}` });
      return { ok: true };
    });
  });

export const saveLeave = createServerFn({ method: "POST", name: "staff-benefits.saveLeave" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; kind: string; from: string; to: string; note?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "timesheets", "edit");
    const rules = await rulesNow(sql), kind = LEAVE_KINDS.find((k) => k.id === data.kind)?.id;
    if (!kind) throw new Error("Choose the kind of leave.");
    if (!isDay(data.from) || !isDay(data.to) || data.to < data.from) throw new Error("Choose the first and the last day of the leave.");
    if (daysBetween(data.from, data.to) > 366) throw new Error("One leave can be up to 366 days.");
    return withTx(sql, async () => {
      const [e] = await sql.query<Row>("select * from employees where id = $1 for update", [data.employeeId]);
      if (!e) throw new Error("Employee not found");
      if (day(e.join_date) && data.from < day(e.join_date)) throw new Error(`${asStr(e.name)} joined on ${dmy(day(e.join_date))}.`);
      if (day(e.left_date) && data.to > day(e.left_date)) throw new Error(`${asStr(e.name)} left on ${dmy(day(e.left_date))}.`);
      const [other] = await sql.query<Row>("select from_date, to_date from employee_leaves where employee_id = $1 and from_date <= $3 and to_date >= $2 limit 1", [data.employeeId, data.from, data.to]);
      if (other) throw new Error(`There is already a leave from ${dmy(day(other.from_date))} to ${dmy(day(other.to_date))}.`);
      const holidays = new Set((await sql.query<Row>("select holiday_date from company_holidays where holiday_date between $1 and $2", [data.from, data.to])).map((h) => day(h.holiday_date)));
      const sheet = new Map((await sql.query<Row>("select id, work_date, time_in, time_out from employee_timesheets where employee_id = $1 and work_date between $2 and $3", [data.employeeId, data.from, data.to])).map((r) => [day(r.work_date), r]));
      const worked = [...sheet].find(([, r]) => r.time_in || r.time_out);
      if (worked) throw new Error(`The timesheet has work time on ${dmy(worked[0])}. Clear that day first, or choose other days.`);
      const days = leaveDaysOf(data.from, data.to, rules.leaveCount, holidays);
      if (!days) throw new Error("These days are all Fridays or holidays.");
      const type = kind === "UNPAID" ? "leave_unpaid" : "leave_paid", id = nid();
      for (const d of eachDay(data.from, data.to)) {
        if (rules.leaveCount === "WORKING" && leaveDaysOf(d, d, "WORKING", holidays) === 0) continue;
        const old = sheet.get(d);
        if (old) await sql.query("update employee_timesheets set day_type = $2, remarks = $3, worked_minutes = 0, overtime_minutes = 0, updated_at = now() where id = $1", [asStr(old.id), type, leaveName(kind)]);
        else await sql.query("insert into employee_timesheets (id, employee_id, work_date, normal_minutes, day_type, remarks) values ($1, $2, $3, $4, $5, $6)", [nid(), data.employeeId, d, Math.round((asNum(e.normal_hours) || 9) * 60), type, leaveName(kind)]);
      }
      await sql.query("insert into employee_leaves (id, employee_id, kind, from_date, to_date, days, note, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8)", [id, data.employeeId, kind, data.from, data.to, days, text(data.note, 300), staff.name]);
      await writeAudit(sql, staff, { action: "LEAVE_ADDED", entityType: "Employee", entityId: data.employeeId, entityNo: asStr(e.employee_code), customerName: asStr(e.name), notes: `${leaveName(kind)} ${data.from} to ${data.to}, ${days} days` });
      return { id, days };
    });
  });

export const deleteLeave = createServerFn({ method: "POST", name: "staff-benefits.deleteLeave" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => ({ id: text(d?.id, 100) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "timesheets", "edit");
    return withTx(sql, async () => {
      const [l] = await sql.query<Row>("select l.*, e.name, e.employee_code from employee_leaves l join employees e on e.id = l.employee_id where l.id = $1 for update of l", [data.id]);
      if (!l) throw new Error("This leave was not found. Reload the page.");
      if ((await sql.query("select id from employee_settlements where employee_id = $1", [asStr(l.employee_id)]))[0]) throw new Error("The final settlement of this person counts this leave. Take the settlement back first.");
      // only the days this leave wrote, and only while nobody typed work time on them
      await sql.query("delete from employee_timesheets where employee_id = $1 and work_date between $2 and $3 and day_type in ('leave_paid', 'leave_unpaid') and time_in is null and time_out is null and remarks = $4", [asStr(l.employee_id), day(l.from_date), day(l.to_date), leaveName(asStr(l.kind))]);
      await sql.query("delete from employee_leaves where id = $1", [data.id]);
      await writeAudit(sql, staff, { action: "LEAVE_DELETED", entityType: "Employee", entityId: asStr(l.employee_id), entityNo: asStr(l.employee_code), customerName: asStr(l.name), notes: `${leaveName(asStr(l.kind))} ${day(l.from_date)} to ${day(l.to_date)}` });
      return { ok: true };
    });
  });

type Accounts = { gratuityExpense: Acc; gratuityPayable: Acc; leaveExpense: Acc; leavePayable: Acc };
type Acc = { code: string; name: string; isNew: boolean };
/** The four accounts: the ones of the chart, else (when a journal is posted) a new account on the first free code. */
async function accountsFor(sql: Sql, create: boolean): Promise<Accounts> {
  const rows = await sql.query<Row>("select code, name, type, account_kind, is_active from accounts");
  const usable = (r: Row | undefined, type: string) => (r && r.is_active !== false && asStr(r.type).toUpperCase() === type && asStr(r.account_kind) !== "heading" ? { code: asStr(r.code), name: asStr(r.name), isNew: false } : null);
  const find = async (code: string, pattern: RegExp, name: string, type: "EXPENSE" | "LIABILITY", from: number): Promise<Acc> => {
    const hit = usable(rows.find((r) => asStr(r.code) === code && (pattern.test(asStr(r.name)))), type) || usable(rows.find((r) => pattern.test(asStr(r.name)) && usable(r, type)), type);
    if (hit) return hit;
    const used = new Set(rows.map((r) => asStr(r.code)));
    let n = from;
    while (used.has(String(n))) n += 1;
    if (create) await sql.query("insert into accounts (id, code, name, type, is_system, is_active) values ($1, $2, $3, $4, false, true)", [nid(), String(n), name, type]);
    rows.push({ code: String(n), name, type, is_active: true });
    return { code: String(n), name, isNew: true };
  };
  return {
    gratuityExpense: await find("", /gratuity.*expense|end of service.*expense/i, "Gratuity Expense", "EXPENSE", 11050),
    gratuityPayable: await find("6004", /gratuity|end of service/i, "Gratuity Payable", "LIABILITY", 6004),
    leaveExpense: await find("11004", /leave|vacation/i, "Leave Salary", "EXPENSE", 11050),
    leavePayable: await find("", /(leave|vacation).*payable/i, "Leave Salary Payable", "LIABILITY", 6005),
  };
}
async function owedInBooks(sql: Sql, code: string, upTo: string): Promise<number> {
  await ensureLiveVoucherColumns(sql);
  const [r] = await sql.query<Row>(`select coalesce(sum(l.credit - l.debit), 0)::float8 as v from vouchers v join voucher_lines l on l.voucher_id = v.id where l.account_code = $1 and v.voucher_date <= $2 and ${LIVE_VOUCHER_SQL}`, [code, upTo]);
  return money(asNum(r?.v));
}

export type ProvisionView = { upTo: string; people: Array<{ id: string; name: string; gratuity: number; leave: number }>; gratuity: { need: number; have: number; book: number }; leave: { need: number; have: number; book: number }; accounts: Accounts; noJoin: string[] };
async function workOutProvision(sql: Sql, upTo: string, create: boolean): Promise<ProvisionView> {
  const rules = await rulesNow(sql);
  if (!isDay(upTo) || upTo > localTodayISO()) throw new Error("Choose a day up to today.");
  const last = await lastProvision(sql);
  if (last && upTo <= last.upTo) throw new Error(`The provision up to ${dmy(last.upTo)} is posted. Choose a later day, or take that one back.`);
  const gone = new Set((await sql.query<Row>("select employee_id from employee_settlements where last_day <= $1", [upTo])).map((r) => asStr(r.employee_id)));
  const all = (await readStaff(sql, rules, upTo)).filter((p) => !gone.has(p.id));
  // a person who is switched off but not settled keeps what is booked for them
  const people = all.filter((p) => p.active || p.booked.gratuity || p.booked.leave).map((p) => ({ id: p.id, name: p.name, gratuity: p.active ? p.gratuity.full : p.booked.gratuity, leave: p.active ? Math.max(0, p.leave.pay) : p.booked.leave }));
  const accounts = await accountsFor(sql, create), need = (k: "gratuity" | "leave") => money(people.reduce((n, p) => n + p[k], 0));
  const part = async (k: "gratuity" | "leave", acc: Acc) => { const have = acc.isNew ? 0 : await owedInBooks(sql, acc.code, upTo), n = need(k); return { need: n, have, book: money(n - have) }; };
  return { upTo, people, gratuity: await part("gratuity", accounts.gratuityPayable), leave: await part("leave", accounts.leavePayable), accounts, noJoin: all.filter((p) => p.active && !p.join).map((p) => p.name) };
}
/** Debit `debit` and credit `credit`; a negative amount goes the other way round. */
function pair(debit: string, credit: string, amount: number, narration: string): JournalLineInput[] {
  if (Math.abs(amount) < moneyHalfUnit()) return [];
  const [d, c] = amount > 0 ? [debit, credit] : [credit, debit], n = money(Math.abs(amount));
  return [{ code: d, debit: n, narration }, { code: c, credit: n, narration }];
}

export const previewProvision = createServerFn({ method: "GET", name: "staff-benefits.previewProvision" })
  .middleware([authMiddleware])
  .validator((d: { upTo: string }) => ({ upTo: text(d?.upTo, 10) }))
  .handler(async ({ data, context }): Promise<ProvisionView> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "payroll", "view");
    return workOutProvision(sql, data.upTo, false);
  });

export const postProvision = createServerFn({ method: "POST", name: "staff-benefits.postProvision" })
  .middleware([authMiddleware])
  .validator((d: { upTo: string }) => ({ upTo: text(d?.upTo, 10) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "add");
    await rulesNow(sql);
    return withTx(sql, async () => {
      await sql.query("select id from settings where id = 'company' for update"); // one provision at a time
      await assertYearOpen(sql, data.upTo, "a provision");
      const v = await workOutProvision(sql, data.upTo, true), id = nid(), a = v.accounts, narration = `Gratuity and leave up to ${dmy(v.upTo)}`;
      const lines = [...pair(a.gratuityExpense.code, a.gratuityPayable.code, v.gratuity.book, "Gratuity"), ...pair(a.leaveExpense.code, a.leavePayable.code, v.leave.book, "Leave salary")];
      if (!lines.length) throw new Error("Nothing to book: the payable accounts already show the right amounts.");
      const posted = await postJournalEntry(sql, { date: v.upTo, voucherType: "JOURNAL", refNo: `GRATUITY-${v.upTo}`, narration, sourceType: "StaffProvision", sourceId: id, createdBy: staff.name, lines });
      await sql.query("insert into staff_provisions (id, up_to, journal_id, gratuity, leave_pay, report, created_by) values ($1, $2, $3, $4, $5, $6, $7)", [id, v.upTo, posted.id, v.gratuity.book, v.leave.book, JSON.stringify(v.people), staff.name]);
      await writeAudit(sql, staff, { action: "STAFF_PROVISION", entityType: "StaffProvision", entityId: id, entityNo: v.upTo, amount: money(v.gratuity.book + v.leave.book), notes: narration });
      return { id };
    });
  });

/** Takes the last provision back (its journal is reversed). */
export const undoProvision = createServerFn({ method: "POST", name: "staff-benefits.undoProvision" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "delete");
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    return withTx(sql, async () => {
      const last = await lastProvision(sql);
      if (!last || last.id !== data.id) throw new Error("Only the last provision can be taken back.");
      await assertYearOpen(sql, last.upTo, "a provision");
      await reverseJournalBySource(sql, "StaffProvision", last.id);
      await sql.query("update staff_provisions set status = 'REVERSED' where id = $1", [last.id]);
      await writeAudit(sql, staff, { action: "STAFF_PROVISION_UNDONE", entityType: "StaffProvision", entityId: last.id, entityNo: last.upTo });
      return { ok: true };
    });
  });

type SettleInput = { employeeId: string; lastDay: string; payDate: string; cashAccount: string; added?: unknown; addedFor?: string; taken?: unknown; takenFor?: string; hold?: boolean };
/** The figures of one person who leaves on a day. */
export const settlementFigures = createServerFn({ method: "GET", name: "staff-benefits.settlementFigures" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; lastDay: string }) => ({ employeeId: text(d?.employeeId, 100), lastDay: text(d?.lastDay, 10) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "payroll", "view");
    const rules = await rulesNow(sql);
    if (!isDay(data.lastDay)) throw new Error("Choose the last working day.");
    const [p] = await readStaff(sql, rules, data.lastDay, data.employeeId);
    if (!p) throw new Error("Employee not found");
    return { person: p, rules };
  });

export const settleEmployee = createServerFn({ method: "POST", name: "staff-benefits.settleEmployee" })
  .middleware([authMiddleware])
  .validator((d: SettleInput) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "add");
    if (!hasPerm(staff.permissions, "employeePayments", "add", staff.role)) throw new Error("A final settlement pays money: the right Salary Payments > Add is needed too.");
    const rules = await rulesNow(sql), added = money(Number(data.added || 0)), taken = money(Number(data.taken || 0)), cash = text(data.cashAccount, 40);
    if (!isDay(data.lastDay) || !isDay(data.payDate)) throw new Error("Choose the last working day and the day of payment.");
    if (!(added >= 0) || !(taken >= 0)) throw new Error("Enter amounts of zero or more.");
    if (added && !text(data.addedFor, 120)) throw new Error("Write what the added amount is for.");
    if (taken && !text(data.takenFor, 120)) throw new Error("Write what the deducted amount is for.");
    await ensurePayrollAccounts(sql);
    return withTx(sql, async () => {
      await assertYearOpen(sql, data.payDate, "a final settlement");
      const [e] = await sql.query<Row>("select * from employees where id = $1 for update", [data.employeeId]);
      if (!e) throw new Error("Employee not found");
      if ((await sql.query("select id from employee_settlements where employee_id = $1", [data.employeeId]))[0]) throw new Error(`${asStr(e.name)} is already settled.`);
      const join = day(e.join_date);
      if (!join || data.lastDay < join) throw new Error("The last working day must be after the joining date.");
      const [later] = await sql.query<Row>("select to_date from employee_leaves where employee_id = $1 and to_date > $2 order by to_date desc limit 1", [data.employeeId, data.lastDay]);
      if (later) throw new Error(`There is a leave up to ${dmy(day(later.to_date))}, after the last working day. Correct it first.`);
      const [bank] = await sql.query<Row>("select * from accounts where code = $1 and is_active = true", [cash]);
      if (!bank || moneyAccountKind(bank) === "") throw new Error("Choose the cash or bank account that pays.");
      const [p] = await readStaff(sql, rules, data.lastDay, data.employeeId), leavePay = p.leave.pay, gratuity = p.gratuity.due;
      const before = money(gratuity + leavePay + added - taken), advances = money(Math.max(0, Math.min(p.advances, before))), net = money(before - advances);
      if (net < -moneyHalfUnit()) throw new Error("The deductions are more than the amount to pay.");
      const a = await accountsFor(sql, true), id = nid(), lines: JournalLineInput[] = [];
      // what the month provisions already put aside for this person leaves the payable account; only the difference is an expense of today
      lines.push(...pair(a.gratuityPayable.code, a.gratuityExpense.code, p.booked.gratuity, "Gratuity put aside before"), ...pair(a.leavePayable.code, a.leaveExpense.code, p.booked.leave, "Leave salary put aside before"));
      const debit = (code: string, amount: number, narration: string) => { if (Math.abs(amount) >= moneyHalfUnit()) lines.push(amount > 0 ? { code, debit: amount, narration } : { code, credit: money(-amount), narration }); };
      debit(a.gratuityExpense.code, gratuity, "Gratuity");
      debit(a.leaveExpense.code, leavePay, `Leave ${p.leave.left} days`);
      debit(asStr(e.expense_account_code) || AC.SALARY_EXP, added, text(data.addedFor, 120));
      debit(AC.DED_RECOVERED, -taken, text(data.takenFor, 120));
      // the open advances, oldest first
      let left = advances;
      const open = await sql.query<Row>(
        `select a.id, a.type, (a.amount - coalesce((select sum(r.amount_recovered) from advance_recoveries r where r.employee_advance_id = a.id), 0))::float8 as rest from employee_advances a
          where a.employee_id = $1 and a.posting_status = 'posted' order by a.entry_date, a.entry_datetime, a.id for update of a`, [data.employeeId]);
      let paidBack = 0, deducted = 0;
      for (const o of open) {
        const take = money(Math.min(left, asNum(o.rest)));
        if (take < moneyHalfUnit()) continue;
        await sql.query("insert into employee_settlement_recoveries (id, settlement_id, employee_advance_id, amount) values ($1, $2, $3, $4)", [nid(), id, asStr(o.id), take]);
        if (asStr(o.type) === "advance") paidBack = money(paidBack + take); else deducted = money(deducted + take);
        left = money(left - take);
      }
      debit(asStr(e.advances_account_code) || AC.EMP_ADVANCES, -paidBack, "Advances taken back");
      debit(AC.DED_RECOVERED, -deducted, "Deductions");
      debit(asStr(bank.code), -net, `Final settlement ${asStr(e.name)}`);
      if (lines.length) {
        const journal = await postJournalEntry(sql, { date: data.payDate, voucherType: "JOURNAL", refNo: `SETTLE-${asStr(e.employee_code)}`, narration: `Final settlement ${asStr(e.name)}, last day ${dmy(data.lastDay)}`, sourceType: "StaffSettlement", sourceId: id, createdBy: staff.name, lines });
        await sql.query("insert into employee_settlements (id, employee_id, last_day, pay_date, gratuity, leave_pay, net, cash_account, journal_id, report, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)", [
          id, data.employeeId, data.lastDay, data.payDate, gratuity, leavePay, net, asStr(bank.code), journal.id,
          JSON.stringify({ gratuity: p.gratuity, leaveDays: p.leave.left, leavePay, added, addedFor: text(data.addedFor, 120), taken, takenFor: text(data.takenFor, 120), advances, join, basic: p.basic, allowances: p.allowances, by: staff.name, account: asStr(bank.name) } satisfies SettlementReport), staff.name,
        ]);
      } else throw new Error("There is nothing to settle for this person. Switch the employee off instead.");
      await sql.query("update employees set status = 'inactive', left_date = $2, updated_at = now() where id = $1", [data.employeeId, data.lastDay]);
      await writeAudit(sql, staff, { action: "FINAL_SETTLEMENT", entityType: "Employee", entityId: data.employeeId, entityNo: asStr(e.employee_code), customerName: asStr(e.name), amount: net, notes: `Last day ${data.lastDay}, gratuity ${gratuity}, leave ${leavePay}` });
      return { id, net };
    });
  });

export const undoSettlement = createServerFn({ method: "POST", name: "staff-benefits.undoSettlement" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "delete");
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    return withTx(sql, async () => {
      const [s] = await sql.query<Row>("select s.*, e.name, e.employee_code from employee_settlements s join employees e on e.id = s.employee_id where s.id = $1 for update of s", [data.id]);
      if (!s) throw new Error("This settlement was not found. Reload the page.");
      await assertYearOpen(sql, day(s.pay_date), "a final settlement");
      const last = await lastProvision(sql);
      if (last && last.upTo >= day(s.last_day) && !last.people[asStr(s.employee_id)]) throw new Error(`The provision up to ${dmy(last.upTo)} was made after this person left. Take that provision back first.`);
      await reverseJournalBySource(sql, "StaffSettlement", data.id);
      await sql.query("delete from employee_settlement_recoveries where settlement_id = $1", [data.id]);
      await sql.query("delete from employee_settlements where id = $1", [data.id]);
      await sql.query("update employees set status = 'active', left_date = null, updated_at = now() where id = $1", [asStr(s.employee_id)]);
      await writeAudit(sql, staff, { action: "FINAL_SETTLEMENT_UNDONE", entityType: "Employee", entityId: asStr(s.employee_id), entityNo: asStr(s.employee_code), customerName: asStr(s.name), amount: asNum(s.net) });
      return { ok: true };
    });
  });
