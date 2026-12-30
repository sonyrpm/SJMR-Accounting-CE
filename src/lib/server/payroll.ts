import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { compareList, sqlListOrder } from "@/lib/list-order";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asBool, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money, moneyHalfUnit } from "@/lib/money";
import { requireModule, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { AC, postJournalEntry, resolveCashCode, reverseJournalBySource, reversePostedJournal, type JournalLineInput } from "@/lib/journal";
import { ensurePayrollAccounts, ensurePayrollSchema } from "@/lib/payroll-schema";
import { insertRetryingDocNo, withDocSave } from "./helpers";
import {
  calcTimesheetDay,
  computePayrollLine,
  defaultRemarks,
  hoursToMinutes,
  isFriday,
  minutesToHours,
  timesheetWorkedDays,
  weekdayName,
  type DayType,
} from "@/lib/payroll-math";

type AnyData = Record<string, unknown>;

function mapEmployee(r: AnyData) {
  const noOvertime = asBool(r.no_overtime);
  return {
    id: asStr(r.id),
    employeeCode: asStr(r.employee_code),
    name: asStr(r.name),
    designation: r.designation ? asStr(r.designation) : "",
    basicSalary: asNum(r.basic_salary),
    otherAllowances: asNum(r.other_allowances),
    otRate: asNum(r.ot_rate),
    bankName: r.bank_name ? asStr(r.bank_name) : "",
    iban: r.iban ? asStr(r.iban) : "",
    joinDate: r.join_date ? asStr(r.join_date).slice(0, 10) : "",
    status: asStr(r.status || "active"),
    expenseAccountCode: asStr(r.expense_account_code || AC.SALARY_EXP),
    payableAccountCode: asStr(r.payable_account_code || AC.SALARY_PAY),
    advancesAccountCode: asStr(r.advances_account_code || AC.EMP_ADVANCES),
    dutyFrom: asStr(r.duty_from || "08:00").slice(0, 5),
    dutyTo: asStr(r.duty_to || (noOvertime ? "18:00" : "19:00")).slice(0, 5),
    restFrom: asStr(r.rest_from || "13:00").slice(0, 5),
    restTo: asStr(r.rest_to || "15:00").slice(0, 5),
    normalHours: asNum(r.normal_hours) || 9,
    defaultDeductionHours: asNum(r.default_deduction_hours),
    noOvertime,
  };
}

async function employeeHasPosted(sql: Awaited<ReturnType<typeof appSql>>, id: string) {
  const p = await sql.query(
    "select count(*)::int as n from payroll_run_lines l join payroll_runs r on r.id = l.payroll_run_id where l.employee_id = $1 and r.status = 'posted'",
    [id],
  );
  const a = await sql.query("select count(*)::int as n from employee_advances where employee_id = $1", [id]);
  return asNum((p[0] as AnyData)?.n) > 0 || asNum((a[0] as AnyData)?.n) > 0;
}

async function outstandingOf(sql: Awaited<ReturnType<typeof appSql>>, advanceId: string) {
  const row = await sql.query("select amount from employee_advances where id = $1", [advanceId]);
  const rec = await sql.query("select coalesce(sum(amount_recovered),0) as s from advance_recoveries where employee_advance_id = $1", [advanceId]);
  const settled = await sql.query("select coalesce(sum(amount),0) as s from employee_settlement_recoveries where employee_advance_id = $1", [advanceId]); // Fix 936: taken back in a final settlement
  return money(asNum((row[0] as AnyData)?.amount) - asNum((rec[0] as AnyData)?.s) - asNum((settled[0] as AnyData)?.s));
}

async function listOutstanding(sql: Awaited<ReturnType<typeof appSql>>, employeeId: string) {
  const rows = await sql.query(
    `select * from employee_advances where employee_id = $1 and posting_status = 'posted' order by entry_date, entry_datetime, id`,
    [employeeId],
  );
  const out: Array<{
    id: string;
    type: string;
    amount: number;
    outstanding: number;
    description: string;
    advanceNo: string;
    entryDate: string;
  }> = [];
  for (const r of rows as AnyData[]) {
    const outstanding = await outstandingOf(sql, asStr(r.id));
    if (outstanding > moneyHalfUnit())
      out.push({
        id: asStr(r.id),
        type: asStr(r.type),
        amount: asNum(r.amount),
        outstanding,
        description: r.description ? asStr(r.description) : "",
        advanceNo: asStr(r.advance_no),
        entryDate: asStr(r.entry_date).slice(0, 10),
      });
  }
  return out;
}

export const listEmployees = createServerFn({ method: "GET", name: "payroll.listEmployees" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string }) => ({ q: String(d?.q ?? "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePayrollSchema(sql);
    await requireModule(sql, context.userId, "employees", "view");
    const q = data.q.trim();
    const rows =
      q
        ? await sql.query(
            `select * from employees where name ilike $1 or employee_code ilike $1 or coalesce(designation,'') ilike $1 order by employee_code`,
            [`%${q}%`],
          )
        : await sql.query("select * from employees order by employee_code");
    const pendingRows = await sql.query<{ employee_id: string; pending: number }>(
      `select e.id as employee_id,
              (coalesce((select sum(l.final_salary) from payroll_run_lines l join payroll_runs r on r.id = l.payroll_run_id where l.employee_id = e.id and r.status = 'posted'),0)
               - coalesce((select sum(p.amount) from employee_payments p where p.employee_id = e.id),0))::float as pending
       from employees e`,
    );
    const pendingMap = new Map(pendingRows.map((r) => [asStr(r.employee_id), asNum(r.pending)]));
    return rows.map((r) => ({
      ...mapEmployee(r as AnyData),
      salaryPending: money(pendingMap.get(asStr((r as AnyData).id)) || 0),
    }));
  });

export const getEmployee = createServerFn({ method: "GET", name: "payroll.getEmployee" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "employees", "view");
    const rows = await sql.query("select * from employees where id = $1", [data.id]);
    if (!rows[0]) throw new Error("Employee not found");
    const locked = await employeeHasPosted(sql, data.id);
    const outstanding = await listOutstanding(sql, data.id);
    return {
      ...mapEmployee(rows[0] as AnyData),
      glLocked: locked,
      outstanding,
    };
  });

export const saveEmployee = createServerFn({ method: "POST", name: "payroll.saveEmployee" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePayrollSchema(sql);
    await ensurePayrollAccounts(sql);
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "employees", editId ? "edit" : "add");
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Name is required");
    let code = String(data.employeeCode || "").trim();
    const expense = String(data.expenseAccountCode || AC.SALARY_EXP);
    const payable = String(data.payableAccountCode || AC.SALARY_PAY);
    const advances = String(data.advancesAccountCode || AC.EMP_ADVANCES);
    const noOt = Boolean(data.noOvertime);
    const dutyFrom = String(data.dutyFrom || "08:00").slice(0, 5);
    const dutyTo = String(data.dutyTo || (noOt ? "18:00" : "19:00")).slice(0, 5);
    const restFrom = String(data.restFrom || "13:00").slice(0, 5);
    const restTo = String(data.restTo || "15:00").slice(0, 5);
    const dedHrs = data.defaultDeductionHours === undefined || data.defaultDeductionHours === null || data.defaultDeductionHours === ""
      ? 0
      : asNum(data.defaultDeductionHours);
    return withTx(sql, async () => {
      let id = editId;
      if (!id) {
        id = nid();
        const sameName = await sql.query<{ id: string }>(
          "select id from employees where lower(name) = lower($1) limit 1",
          [name],
        );
        if (sameName[0] && !data.allowDuplicateName) {
          throw new Error(`An employee named “${name}” already exists. Confirm to save anyway.`);
        }
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_employee_no",
            prefixField: "employee_prefix",
            defaultPrefix: "EMP/",
            preferredNo: code,
            label: "Employee",
          },
          async (docNo) => {
            code = docNo;
            await sql.query(
              `insert into employees (
            id, employee_code, name, designation, basic_salary, other_allowances, ot_rate,
            bank_name, iban, join_date, status, expense_account_code, payable_account_code, advances_account_code,
            duty_from, duty_to, rest_from, rest_to, normal_hours, default_deduction_hours, no_overtime
          ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
              [
                id,
                docNo,
                name,
                data.designation || null,
                money(data.basicSalary),
                money(data.otherAllowances),
                money(data.otRate),
                data.bankName || null,
                data.iban || null,
                data.joinDate || null,
                data.status === "inactive" ? "inactive" : "active",
                expense,
                payable,
                advances,
                dutyFrom,
                dutyTo,
                restFrom,
                restTo,
                asNum(data.normalHours) || (noOt ? 8 : 9),
                dedHrs,
                noOt,
              ],
            );
          },
        );
        code = assigned.no;
      } else {
        const existing = await sql.query("select * from employees where id = $1", [id]);
        if (!existing[0]) throw new Error("Employee not found");
        const locked = await employeeHasPosted(sql, id);
        if (!code) code = asStr((existing[0] as AnyData).employee_code);
        if (code !== asStr((existing[0] as AnyData).employee_code)) {
          if ((await sql.query("select id from employees where employee_code = $1 and id <> $2", [code, id]))[0])
            throw new Error(`Employee code ${code} already exists`);
        }
        const sameName = await sql.query<{ id: string }>(
          "select id from employees where lower(name) = lower($1) and id <> $2 limit 1",
          [name, id],
        );
        if (sameName[0] && !data.allowDuplicateName) {
          throw new Error(`An employee named “${name}” already exists. Confirm to save anyway.`);
        }
        const exp = locked ? asStr((existing[0] as AnyData).expense_account_code) : expense;
        const pay = locked ? asStr((existing[0] as AnyData).payable_account_code) : payable;
        const adv = locked ? asStr((existing[0] as AnyData).advances_account_code) : advances;
        await sql.query(
          `update employees set employee_code=$1, name=$2, designation=$3, basic_salary=$4, other_allowances=$5,
             ot_rate=$6, bank_name=$7, iban=$8, join_date=$9, status=$10, expense_account_code=$11,
             payable_account_code=$12, advances_account_code=$13, duty_from=$14, duty_to=$15, rest_from=$16,
             rest_to=$17, normal_hours=$18, default_deduction_hours=$19, no_overtime=$20, updated_at=now() where id=$21`,
          [
            code,
            name,
            data.designation || null,
            money(data.basicSalary),
            money(data.otherAllowances),
            money(data.otRate),
            data.bankName || null,
            data.iban || null,
            data.joinDate || null,
            data.status === "inactive" ? "inactive" : "active",
            exp,
            pay,
            adv,
            dutyFrom,
            dutyTo,
            restFrom,
            restTo,
            asNum(data.normalHours) || (noOt ? 8 : 9),
            asNum(data.defaultDeductionHours),
            noOt,
            id,
          ],
        );
      }
      await writeAudit(sql, staff, {
        action: editId ? "UPDATE_EMPLOYEE" : "CREATE_EMPLOYEE",
        entityType: "Employee",
        entityId: id,
        entityNo: code,
        customerName: name,
      });
      return {
        id,
        employeeCode: code,
      };
    });
  });

export const deleteEmployee = createServerFn({ method: "POST", name: "payroll.deleteEmployee" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "employees", "delete");
    if (await employeeHasPosted(sql, data.id))
      throw new Error("Cannot delete — this employee has payroll or advance history. Deactivate instead.");
    const row = await sql.query("select employee_code, name from employees where id = $1", [data.id]);
    return withTx(sql, async () => {
      await sql.query("delete from employee_timesheets where employee_id = $1", [data.id]);
      await sql.query("delete from employees where id = $1", [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_EMPLOYEE",
        entityType: "Employee",
        entityId: data.id,
        entityNo: asStr((row[0] as AnyData)?.employee_code),
        customerName: asStr((row[0] as AnyData)?.name),
      });
      return { ok: true };
    });
  });

export const listHolidays = createServerFn({ method: "GET", name: "payroll.listHolidays" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "timesheets", "view");
    await ensurePayrollSchema(sql);
    return (await sql.query("select * from company_holidays order by holiday_date")).map((r) => ({
      id: asStr((r as AnyData).id),
      date: asStr((r as AnyData).holiday_date).slice(0, 10),
      name: asStr((r as AnyData).name),
    }));
  });

export const saveHoliday = createServerFn({ method: "POST", name: "payroll.saveHoliday" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "timesheets", "add");
    const date = String(data.date || "").slice(0, 10);
    const name = String(data.name || "").trim();
    if (!date || !name) throw new Error("Date and name required");
    const id = data.id ? String(data.id) : nid();
    await sql.query(
      `insert into company_holidays (id, holiday_date, name) values ($1,$2,$3)
       on conflict (holiday_date) do update set name = excluded.name`,
      [id, date, name],
    );
    await sql.query(
      `update employee_timesheets t
         set day_type = 'holiday', remarks = $1,
             overtime_minutes = case when coalesce(e.no_overtime, false) then 0 else t.worked_minutes end,
             updated_at = now()
         from employees e
        where e.id = t.employee_id and t.work_date = $2`,
      [name, date],
    );
    return { id };
  });

export const deleteHoliday = createServerFn({ method: "POST", name: "payroll.deleteHoliday" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    await requireModule(sql, context.userId, "timesheets", "delete");
    await sql.query("delete from company_holidays where id = $1", [data.id]);
    return { ok: true };
  });

function datesInRange(from: string, to: string) {
  const out: string[] = [];
  const start = new Date(from + "T00:00:00Z");
  const end = new Date(to + "T00:00:00Z");
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

export const loadTimesheet = createServerFn({ method: "GET", name: "payroll.loadTimesheet" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "timesheets", "view");
    await ensurePayrollSchema(sql);
    const emp = await sql.query("select * from employees where id = $1", [data.employeeId]);
    if (!emp[0]) throw new Error("Employee not found");
    const employee = mapEmployee(emp[0] as AnyData);
    const holidays = await sql.query("select holiday_date, name from company_holidays where holiday_date between $1 and $2", [
      data.from,
      data.to,
    ]);
    const holMap = new Map(
      (holidays as AnyData[]).map((h) => [asStr(h.holiday_date).slice(0, 10), asStr(h.name)]),
    );
    const saved = await sql.query(
      "select * from employee_timesheets where employee_id = $1 and work_date between $2 and $3 order by work_date",
      [data.employeeId, data.from, data.to],
    );
    const savedMap = new Map((saved as AnyData[]).map((r) => [asStr(r.work_date).slice(0, 10), r]));
    const days = datesInRange(data.from, data.to).map((date) => {
      const row = savedMap.get(date);
      if (row) {
        const dayType = asStr(row.day_type || "normal") as DayType;
        const calc = calcTimesheetDay({
          timeIn: row.time_in ? asStr(row.time_in).slice(0, 5) : null,
          timeOut: row.time_out ? asStr(row.time_out).slice(0, 5) : null,
          restFrom: asStr(row.rest_from || employee.restFrom).slice(0, 5),
          restTo: asStr(row.rest_to || employee.restTo).slice(0, 5),
          noRest: asBool(row.no_rest),
          deductionHours: minutesToHours(asNum(row.deduction_minutes)),
          normalHours: minutesToHours(asNum(row.normal_minutes) || hoursToMinutes(employee.normalHours)),
          dayType,
          noOvertime: employee.noOvertime,
        });
        return {
          id: asStr(row.id),
          date,
          day: weekdayName(date),
          dutyFrom: asStr(row.duty_from || employee.dutyFrom).slice(0, 5),
          dutyTo: asStr(row.duty_to || employee.dutyTo).slice(0, 5),
          restFrom: asStr(row.rest_from || employee.restFrom).slice(0, 5),
          restTo: asStr(row.rest_to || employee.restTo).slice(0, 5),
          timeIn: row.time_in ? asStr(row.time_in).slice(0, 5) : "",
          timeOut: row.time_out ? asStr(row.time_out).slice(0, 5) : "",
          noRest: asBool(row.no_rest),
          deductionHours: minutesToHours(asNum(row.deduction_minutes)),
          normalHours: minutesToHours(asNum(row.normal_minutes) || hoursToMinutes(employee.normalHours)),
          workedHours: minutesToHours(asNum(row.worked_minutes)),
          overtimeHours: calc.overtimeHours,
          dayType,
          remarks: row.remarks ? asStr(row.remarks) : "",
          saved: true,
        };
      }
      const hol = holMap.get(date);
      const dayType: DayType = hol ? "holiday" : isFriday(date) ? "friday_off" : "normal";
      const fillOffice = employee.noOvertime && dayType === "normal";
      const timeIn = fillOffice ? "08:00" : "";
      const timeOut = fillOffice ? "18:00" : "";
      const calc = calcTimesheetDay({
        timeIn,
        timeOut,
        restFrom: employee.restFrom,
        restTo: employee.restTo,
        noRest: false,
        deductionHours: employee.defaultDeductionHours || 0,
        normalHours: employee.normalHours,
        dayType,
        noOvertime: employee.noOvertime,
      });
      return {
        id: "",
        date,
        day: weekdayName(date),
        dutyFrom: employee.dutyFrom,
        dutyTo: employee.noOvertime ? (employee.dutyTo === "19:00" ? "18:00" : employee.dutyTo) : employee.dutyTo,
        restFrom: employee.restFrom,
        restTo: employee.restTo,
        timeIn,
        timeOut,
        noRest: false,
        deductionHours: employee.defaultDeductionHours || 0,
        normalHours: employee.normalHours,
        workedHours: calc.workedHours,
        overtimeHours: calc.overtimeHours,
        dayType,
        remarks: defaultRemarks(dayType, hol),
        saved: false,
      };
    });
    const totalOtMinutes = days.reduce((s, d) => s + hoursToMinutes(d.overtimeHours), 0);
    const hint = timesheetWorkedDays(days);
    return {
      employee,
      from: data.from,
      to: data.to,
      days,
      totalWorkDays: hint.workDays,
      totalOtHours: minutesToHours(totalOtMinutes),
      payableDaysHint: hint.payableDays,
    };
  });

export const saveTimesheetDays = createServerFn({ method: "POST", name: "payroll.saveTimesheetDays" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "timesheets", "edit");
    const emp = await sql.query("select * from employees where id = $1", [data.employeeId]);
    if (!emp[0]) throw new Error("Employee not found");
    const noOvertime = data.noOvertime == null ? asBool((emp[0] as AnyData).no_overtime) : Boolean(data.noOvertime);
    await withTx(sql, async () => {
      if (data.noOvertime != null) {
        await sql.query("update employees set no_overtime=$1, updated_at=now() where id=$2", [noOvertime, data.employeeId]);
      }
      const days = Array.isArray(data.days) ? data.days : [];
      for (const raw of days as AnyData[]) {
        const date = String(raw.date || "").slice(0, 10);
        if (!date) continue;
        const dayType = String(raw.dayType || "normal");
        const calc = calcTimesheetDay({
          timeIn: String(raw.timeIn || "") || null,
          timeOut: String(raw.timeOut || "") || null,
          restFrom: String(raw.restFrom || "") || null,
          restTo: String(raw.restTo || "") || null,
          noRest: Boolean(raw.noRest),
          deductionHours: asNum(raw.deductionHours),
          normalHours: asNum(raw.normalHours) || asNum((emp[0] as AnyData).normal_hours) || 9,
          dayType,
          noOvertime,
        });
        const existing = await sql.query("select id from employee_timesheets where employee_id = $1 and work_date = $2", [
          data.employeeId,
          date,
        ]);
        const id = asStr((existing[0] as AnyData)?.id) || nid();
        if (existing[0])
          await sql.query(
            `update employee_timesheets set duty_from=$1, duty_to=$2, rest_from=$3, rest_to=$4, time_in=$5, time_out=$6,
               no_rest=$7, deduction_minutes=$8, normal_minutes=$9, worked_minutes=$10, overtime_minutes=$11,
               day_type=$12, remarks=$13, updated_at=now() where id=$14`,
            [
              String(raw.dutyFrom || "").slice(0, 5) || null,
              String(raw.dutyTo || "").slice(0, 5) || null,
              String(raw.restFrom || "").slice(0, 5) || null,
              String(raw.restTo || "").slice(0, 5) || null,
              String(raw.timeIn || "").slice(0, 5) || null,
              String(raw.timeOut || "").slice(0, 5) || null,
              Boolean(raw.noRest),
              hoursToMinutes(asNum(raw.deductionHours)),
              hoursToMinutes(asNum(raw.normalHours) || 9),
              calc.workedMinutes,
              calc.overtimeMinutes,
              dayType,
              raw.remarks ? String(raw.remarks) : null,
              id,
            ],
          );
        else
          await sql.query(
            `insert into employee_timesheets (
              id, employee_id, work_date, duty_from, duty_to, rest_from, rest_to, time_in, time_out,
              no_rest, deduction_minutes, normal_minutes, worked_minutes, overtime_minutes, day_type, remarks
            ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
            [
              id,
              data.employeeId,
              date,
              String(raw.dutyFrom || "").slice(0, 5) || null,
              String(raw.dutyTo || "").slice(0, 5) || null,
              String(raw.restFrom || "").slice(0, 5) || null,
              String(raw.restTo || "").slice(0, 5) || null,
              String(raw.timeIn || "").slice(0, 5) || null,
              String(raw.timeOut || "").slice(0, 5) || null,
              Boolean(raw.noRest),
              hoursToMinutes(asNum(raw.deductionHours)),
              hoursToMinutes(asNum(raw.normalHours) || 9),
              calc.workedMinutes,
              calc.overtimeMinutes,
              dayType,
              raw.remarks ? String(raw.remarks) : null,
            ],
          );
      }
    });
    await writeAudit(sql, staff, {
      action: "SAVE_TIMESHEET",
      entityType: "Timesheet",
      entityId: String(data.employeeId || ""),
      notes: `${Array.isArray(data.days) ? data.days.length : 0} day(s)`,
    });
    return { ok: true };
  });

function mapAdvance(r: AnyData, outstanding: number) {
  return {
    id: asStr(r.id),
    advanceNo: asStr(r.advance_no),
    employeeId: asStr(r.employee_id),
    employeeName: r.employee_name ? asStr(r.employee_name) : "",
    employeeCode: r.employee_code ? asStr(r.employee_code) : "",
    type: asStr(r.type),
    amount: asNum(r.amount),
    outstanding,
    description: r.description ? asStr(r.description) : "",
    entryDate: asStr(r.entry_date).slice(0, 10),
    postingStatus: asStr(r.posting_status),
    cashAccount: r.cash_account ? asStr(r.cash_account) : "",
    journalId: r.journal_id ? asStr(r.journal_id) : "",
  };
}

export const listAdvances = createServerFn({ method: "GET", name: "payroll.listAdvances" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; employeeId?: string; sortBy?: string; sortDir?: string }) => ({
    q: String(d?.q ?? ""),
    employeeId: String(d?.employeeId ?? ""),
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "advances", "view");
    await ensurePayrollSchema(sql);
    const params: unknown[] = [];
    let where = "1=1";
    if (data.employeeId) {
      params.push(data.employeeId);
      where += ` and a.employee_id = $${params.length}`;
    }
    if (data.q.trim()) {
      params.push(`%${data.q.trim()}%`);
      where += ` and (a.advance_no ilike $${params.length} or e.name ilike $${params.length} or coalesce(a.description,'') ilike $${params.length} or a.entry_date::text ilike $${params.length})`;
    }
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "a.advance_no", kind: "doc" },
      date: { sql: "a.entry_date", kind: "date" },
      employee: { sql: "e.name", kind: "text" },
      type: { sql: "a.type", kind: "text" },
      amount: { sql: "a.amount", kind: "number" },
      status: { sql: "a.posting_status", kind: "status" },
    }, "a.entry_date desc nulls last, a.advance_no desc nulls last, a.id asc");
    const rows = await sql.query(
      `select a.*, e.name as employee_name, e.employee_code
       from employee_advances a join employees e on e.id = a.employee_id
       where ${where} order by ${order} ${data.sortBy === "outstanding" ? "" : "limit 200"}`,
      params,
    );
    const out = [];
    for (const r of rows as AnyData[]) out.push(mapAdvance(r, await outstandingOf(sql, asStr(r.id))));
    if (data.sortBy === "outstanding") {
      out.sort((a, b) => compareList(a.outstanding, b.outstanding, "number", data.sortDir) || a.id.localeCompare(b.id));
      return out.slice(0, 200);
    }
    return out;
  });

export const saveAdvance = createServerFn({ method: "POST", name: "payroll.saveAdvance" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePayrollSchema(sql);
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "advances", editId ? "edit" : "add");
    const employeeId = String(data.employeeId || "");
    const amount = money(data.amount);
    const type = String(data.type || "advance") === "deduction" ? "deduction" : "advance";
    if (!employeeId || amount <= 0) throw new Error("Employee and amount are required");
    return withTx(sql, async () => {
      if (editId) {
        const old = await sql.query("select * from employee_advances where id = $1", [editId]);
        if (!old[0]) throw new Error("Not found");
        if (asStr((old[0] as AnyData).posting_status) === "posted") throw new Error("Posted advances cannot be edited. Reverse instead.");
        await sql.query(
          `update employee_advances set employee_id=$1, type=$2, amount=$3, description=$4, entry_date=$5, cash_account=$6
           where id=$7`,
          [employeeId, type, amount, data.description || null, String(data.entryDate || "").slice(0, 10), data.cashAccount || null, editId],
        );
        return {
          id: editId,
          advanceNo: asStr((old[0] as AnyData).advance_no),
        };
      }
      const id = nid();
      let no: string;
      const assigned = await insertRetryingDocNo(
        sql,
        {
          nextField: "next_advance_no",
          prefixField: "advance_prefix",
          defaultPrefix: "ADV/",
          label: "Advance",
        },
        async (docNo) => {
          no = docNo;
          await sql.query(
            `insert into employee_advances (id, advance_no, employee_id, type, amount, description, entry_date, posting_status, cash_account)
         values ($1,$2,$3,$4,$5,$6,$7,'draft',$8)`,
            [
              id,
              docNo,
              employeeId,
              type,
              amount,
              data.description || null,
              String(data.entryDate || new Date().toISOString().slice(0, 10)).slice(0, 10),
              data.cashAccount || null,
            ],
          );
        },
      );
      no = assigned.no;
      await writeAudit(sql, staff, {
        action: "CREATE_ADVANCE",
        entityType: "EmployeeAdvance",
        entityId: id,
        entityNo: no,
        amount,
      });
      return {
        id,
        advanceNo: no,
      };
    });
  });

export const postAdvance = createServerFn({ method: "POST", name: "payroll.postAdvance" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "advances", "add");
    return withDocSave(`advance-post:${data.id}`, () => withTx(sql, async () => {
      const rows = await sql.query("select * from employee_advances where id = $1", [data.id]);
      if (!rows[0]) throw new Error("Not found");
      if (asStr((rows[0] as AnyData).posting_status) === "posted") throw new Error("Already posted");
      const emp = await sql.query("select * from employees where id = $1", [asStr((rows[0] as AnyData).employee_id)]);
      if (!emp[0]) throw new Error("Employee missing");
      const amount = asNum((rows[0] as AnyData).amount);
      const type = asStr((rows[0] as AnyData).type);
      let journalId: string | null = null;
      if (type === "advance") {
        const cash = await resolveCashCode(sql, asStr((rows[0] as AnyData).cash_account), "BANK_TRANSFER", "out");
        const advCode = asStr((emp[0] as AnyData).advances_account_code || AC.EMP_ADVANCES);
        journalId = (
          await postJournalEntry(sql, {
            date: asStr((rows[0] as AnyData).entry_date).slice(0, 10),
            voucherType: "ADVANCE",
            refNo: asStr((rows[0] as AnyData).advance_no),
            narration: `Advance ${asStr((rows[0] as AnyData).advance_no)} — ${asStr((emp[0] as AnyData).name)}`,
            sourceType: "EmployeeAdvance",
            sourceId: data.id,
            createdBy: staff.name,
            lines: [
              {
                code: advCode,
                debit: amount,
                narration: "Employee advance",
              },
              {
                code: cash,
                credit: amount,
                narration: "Bank/Cash",
              },
            ],
          })
        ).id;
      }
      await sql.query(`update employee_advances set posting_status='posted', posted_at=now(), posted_by=$1, journal_id=$2 where id=$3`, [
        staff.name,
        journalId,
        data.id,
      ]);
      await writeAudit(sql, staff, {
        action: "POST_ADVANCE",
        entityType: "EmployeeAdvance",
        entityId: data.id,
        entityNo: asStr((rows[0] as AnyData).advance_no),
        amount,
        customerName: asStr((emp[0] as AnyData).name),
      });
      return {
        ok: true,
        journalId,
      };
    }));
  });

export const deleteAdvance = createServerFn({ method: "POST", name: "payroll.deleteAdvance" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "advances", "delete");
    const row = await sql.query("select * from employee_advances where id = $1", [data.id]);
    if (!row[0]) throw new Error("Not found");
    return withTx(sql, async () => {
      const rec = await sql.query("select ((select count(*) from advance_recoveries where employee_advance_id = $1) + (select count(*) from employee_settlement_recoveries where employee_advance_id = $1))::int as n", [data.id]);
      if (asNum((rec[0] as AnyData)?.n) > 0) throw new Error("Cannot delete — recoveries exist on payroll runs");
      if (asStr((row[0] as AnyData).posting_status) === "posted" && (row[0] as AnyData).journal_id)
        await reverseJournalBySource(sql, "EmployeeAdvance", data.id);
      await sql.query("delete from employee_advances where id = $1", [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_ADVANCE",
        entityType: "EmployeeAdvance",
        entityId: data.id,
        entityNo: asStr((row[0] as AnyData).advance_no),
      });
      return { ok: true };
    });
  });

export const advanceHistory = createServerFn({ method: "GET", name: "payroll.advanceHistory" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "advances", "view");
    const emp = await sql.query("select * from employees where id = $1", [data.employeeId]);
    if (!emp[0]) throw new Error("Employee not found");
    const adv = await sql.query("select * from employee_advances where employee_id = $1 order by entry_date, entry_datetime", [
      data.employeeId,
    ]);
    const recs = await sql.query(
      `select r.*, a.advance_no, a.type, a.amount as original_amount, p.run_no
       from advance_recoveries r
       join employee_advances a on a.id = r.employee_advance_id
       join payroll_runs p on p.id = r.payroll_run_id
       where a.employee_id = $1 order by r.recovered_at`,
      [data.employeeId],
    );
    // Fix 936: advances taken back in a final settlement
    recs.push(...await sql.query(
      `select r.amount as amount_recovered, s.created_at as recovered_at, a.advance_no, 'final settlement' as run_no
       from employee_settlement_recoveries r join employee_advances a on a.id = r.employee_advance_id join employee_settlements s on s.id = r.settlement_id where a.employee_id = $1`,
      [data.employeeId],
    ));
    const events: Array<{ date: string; time: string; type: string; description: string; amount: number; running: number }> = [];
    for (const a of adv as AnyData[]) {
      const amt = asNum(a.amount);
      const posted = asStr(a.posting_status) === "posted";
      events.push({
        date: asStr(a.entry_date).slice(0, 10),
        time: asStr(a.entry_datetime).slice(11, 16),
        type: asStr(a.type),
        description: `${asStr(a.advance_no)} ${asStr(a.posting_status)} — ${asStr(a.description || "")}`.trim(),
        amount: posted ? amt : 0,
        running: 0,
      });
      if (!posted) events[events.length - 1].description += " (draft — not on books)";
    }
    for (const r of recs as AnyData[]) {
      const amt = asNum(r.amount_recovered);
      events.push({
        date: asStr(r.recovered_at).slice(0, 10),
        time: asStr(r.recovered_at).slice(11, 16),
        type: "recovery",
        description: `Recovered on ${asStr(r.run_no)} from ${asStr(r.advance_no)}`,
        amount: -amt,
        running: 0,
      });
    }
    events.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    let running = 0;
    for (const e of events) {
      running = money(running + e.amount);
      e.running = running;
    }
    return {
      employee: mapEmployee(emp[0] as AnyData),
      events,
    };
  });

function mapRun(r: AnyData) {
  return {
    id: asStr(r.id),
    runNo: asStr(r.run_no),
    periodFrom: asStr(r.period_from).slice(0, 10),
    periodTo: asStr(r.period_to).slice(0, 10),
    status: asStr(r.status),
    journalId: r.journal_id ? asStr(r.journal_id) : "",
    postedAt: r.posted_at ? asStr(r.posted_at) : "",
    postedBy: r.posted_by ? asStr(r.posted_by) : "",
  };
}

export const listPayrollRuns = createServerFn({ method: "GET", name: "payroll.listPayrollRuns" })
  .middleware([authMiddleware])
  .validator((d?: { sortBy?: string; sortDir?: string }) => ({
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "payroll", "view");
    await ensurePayrollSchema(sql);
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "run_no", kind: "doc" },
      period: { sql: "period_from", kind: "date" },
      status: { sql: "status", kind: "status" },
    }, "period_from desc nulls last, run_no desc nulls last");
    return (await sql.query(`select * from payroll_runs order by ${order} limit 100`)).map((r) =>
      mapRun(r as AnyData),
    );
  });

export const getPayrollRun = createServerFn({ method: "GET", name: "payroll.getPayrollRun" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "payroll", "view");
    const run = await sql.query("select * from payroll_runs where id = $1", [data.id]);
    if (!run[0]) throw new Error("Payroll run not found");
    const lines = await sql.query(
      `select l.*, e.name as employee_name, e.employee_code
       from payroll_run_lines l join employees e on e.id = l.employee_id
       where l.payroll_run_id = $1 order by e.employee_code`,
      [data.id],
    );
    const pays = await sql.query("select count(*)::int as n from employee_payments where payroll_run_id = $1", [data.id]);
    const advanceByEmp = new Map<string, number>();
    for (const l of lines as AnyData[]) {
      const empId = asStr(l.employee_id);
      if (advanceByEmp.has(empId)) continue;
      const srcs = await listOutstanding(sql, empId);
      advanceByEmp.set(
        empId,
        srcs.filter((s) => s.type === "advance").reduce((sum, s) => sum + s.outstanding, 0),
      );
    }
    return {
      ...mapRun(run[0] as AnyData),
      locked: asStr((run[0] as AnyData).status) === "posted" && asNum((pays[0] as AnyData)?.n) > 0,
      paidCount: asNum((pays[0] as AnyData)?.n),
      lines: (lines as AnyData[]).map((l) => ({
        id: asStr(l.id),
        employeeId: asStr(l.employee_id),
        employeeName: asStr(l.employee_name),
        employeeCode: asStr(l.employee_code),
        basicSalary: asNum(l.basic_salary),
        otherAllowances: asNum(l.other_allowances),
        workedDays: asNum(l.worked_days),
        otRate: asNum(l.ot_rate),
        otHours: asNum(l.ot_hours),
        otAmount: asNum(l.ot_amount),
        bonus: asNum(l.bonus),
        deduction1Desc: l.deduction1_desc ? asStr(l.deduction1_desc) : "",
        deduction1Amount: asNum(l.deduction1_amount),
        deduction2Desc: l.deduction2_desc ? asStr(l.deduction2_desc) : "",
        deduction2Amount: asNum(l.deduction2_amount),
        totalDeduction: asNum(l.deduction1_amount) + asNum(l.deduction2_amount),
        totalAdvance: advanceByEmp.get(asStr(l.employee_id)) || 0,
        finalSalary: asNum(l.final_salary),
        expenseAccountCode: asStr(l.expense_account_code),
        payableAccountCode: asStr(l.payable_account_code),
        advancesAccountCode: asStr(l.advances_account_code),
      })),
    };
  });

export const startPayrollRun = createServerFn({ method: "POST", name: "payroll.startPayrollRun" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePayrollSchema(sql);
    await ensurePayrollAccounts(sql);
    const staff = await requireModule(sql, context.userId, "payroll", "add");
    const from = String(data.periodFrom || "").slice(0, 10);
    const to = String(data.periodTo || "").slice(0, 10);
    if (!from || !to || from > to) throw new Error("Choose a valid period");
    return withTx(sql, async () => {
      const clash = await sql.query<{ run_no: string }>(
        `select run_no from payroll_runs
         where status <> 'reversed' and period_from <= $2 and period_to >= $1
         order by run_no limit 1`,
        [from, to],
      );
      if (clash[0]) throw new Error(`A payroll run already exists for this period (${clash[0].run_no})`);
      const id = nid();
      let no: string;
      const assigned = await insertRetryingDocNo(
        sql,
        {
          nextField: "next_payroll_no",
          prefixField: "payroll_prefix",
          defaultPrefix: "PR/",
          label: "Payroll run",
        },
        async (docNo) => {
          no = docNo;
          await sql.query(`insert into payroll_runs (id, run_no, period_from, period_to, status) values ($1,$2,$3,$4,'draft')`, [
            id,
            docNo,
            from,
            to,
          ]);
        },
      );
      no = assigned.no;
      const emps = await sql.query("select * from employees where status = 'active' order by employee_code");
      for (const e of emps as AnyData[]) {
        const outstanding = await listOutstanding(sql, asStr(e.id));
        const d1 = money(outstanding.reduce((s, x) => s + x.outstanding, 0));
        const desc = outstanding.map((x) => `${x.advanceNo} ${x.type} ${x.outstanding.toFixed(2)}`).join("; ");
        const calc = computePayrollLine({
          basicSalary: asNum(e.basic_salary),
          otherAllowances: asNum(e.other_allowances),
          workedDays: 30,
          otRate: asNum(e.ot_rate),
          otHours: 0,
          bonus: 0,
          deduction1Amount: d1,
          deduction2Amount: 0,
        });
        await sql.query(
          `insert into payroll_run_lines (
            id, payroll_run_id, employee_id, basic_salary, other_allowances, worked_days, ot_rate, ot_hours,
            ot_amount, bonus, deduction1_desc, deduction1_amount, deduction2_desc, deduction2_amount, final_salary,
            expense_account_code, payable_account_code, advances_account_code
          ) values ($1,$2,$3,$4,$5,30,$6,0,$7,0,$8,$9,'',0,$10,$11,$12,$13)`,
          [
            nid(),
            id,
            asStr(e.id),
            asNum(e.basic_salary),
            asNum(e.other_allowances),
            asNum(e.ot_rate),
            calc.otAmount,
            desc || "Advances / deductions",
            d1,
            calc.finalSalary,
            asStr(e.expense_account_code || AC.SALARY_EXP),
            asStr(e.payable_account_code || AC.SALARY_PAY),
            asStr(e.advances_account_code || AC.EMP_ADVANCES),
          ],
        );
      }
      await writeAudit(sql, staff, {
        action: "CREATE_PAYROLL",
        entityType: "PayrollRun",
        entityId: id,
        entityNo: no,
      });
      return {
        id,
        runNo: no,
      };
    });
  });

export const savePayrollDraft = createServerFn({ method: "POST", name: "payroll.savePayrollDraft" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "edit");
    const run = await sql.query("select * from payroll_runs where id = $1", [data.id]);
    if (!run[0]) throw new Error("Run not found");
    if (asStr((run[0] as AnyData).status) !== "draft") throw new Error("Posted runs cannot be edited. Reverse, then post a corrected run.");
    const lines = Array.isArray(data.lines) ? (data.lines as AnyData[]) : [];
    await withTx(sql, async () => {
      for (const line of lines) {
        const emp = await sql.query("select * from employees where id = $1", [line.employeeId]);
        if (!emp[0]) throw new Error("Employee missing");
        const calc = computePayrollLine(line as never);
        const existing = await sql.query("select id from payroll_run_lines where payroll_run_id = $1 and employee_id = $2", [
          data.id,
          line.employeeId,
        ]);
        const vals = [
          money(line.basicSalary),
          money(line.otherAllowances),
          calc.workedDays,
          money(line.otRate),
          money(line.otHours),
          calc.otAmount,
          money(line.bonus),
          line.deduction1Desc || null,
          money(line.deduction1Amount),
          line.deduction2Desc || null,
          money(line.deduction2Amount),
          calc.finalSalary,
        ];
        if (existing[0])
          await sql.query(
            `update payroll_run_lines set basic_salary=$1, other_allowances=$2, worked_days=$3, ot_rate=$4, ot_hours=$5,
               ot_amount=$6, bonus=$7, deduction1_desc=$8, deduction1_amount=$9, deduction2_desc=$10, deduction2_amount=$11,
               final_salary=$12 where id=$13`,
            [...vals, (existing[0] as AnyData).id],
          );
        else
          await sql.query(
            `insert into payroll_run_lines (
              id, payroll_run_id, employee_id, basic_salary, other_allowances, worked_days, ot_rate, ot_hours,
              ot_amount, bonus, deduction1_desc, deduction1_amount, deduction2_desc, deduction2_amount, final_salary,
              expense_account_code, payable_account_code, advances_account_code
            ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
            [
              nid(),
              data.id,
              line.employeeId,
              ...vals,
              asStr((emp[0] as AnyData).expense_account_code || AC.SALARY_EXP),
              asStr((emp[0] as AnyData).payable_account_code || AC.SALARY_PAY),
              asStr((emp[0] as AnyData).advances_account_code || AC.EMP_ADVANCES),
            ],
          );
      }
    });
    await writeAudit(sql, staff, {
      action: "SAVE_PAYROLL_DRAFT",
      entityType: "PayrollRun",
      entityId: String(data.id || ""),
      entityNo: asStr((run[0] as AnyData).run_no),
    });
    return { ok: true };
  });

export const postPayrollRun = createServerFn({ method: "POST", name: "payroll.postPayrollRun" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "add");
    return withDocSave(`payroll-post:${data.id}`, () => withTx(sql, async () => {
      const run = await sql.query("select * from payroll_runs where id = $1", [data.id]);
      if (!run[0]) throw new Error("Run not found");
      if (asStr((run[0] as AnyData).status) === "posted") throw new Error("This run is already posted.");
      if (asStr((run[0] as AnyData).status) === "reversed") throw new Error("Reversed runs cannot be re-posted. Start a new run.");
      await sql.query("delete from payroll_run_lines where payroll_run_id = $1", [data.id]);
      const expDebit = new Map<string, number>();
      const payCredit = new Map<string, number>();
      const advCredit = new Map<string, number>();
      let otherDeductions = 0;
      const snapshots: Array<{ lineId: string; empId: string; calc: ReturnType<typeof computePayrollLine>; line: AnyData; emp: AnyData }> =
        [];
      const inputLines = Array.isArray(data.lines) ? (data.lines as AnyData[]) : [];
      for (const line of inputLines) {
        const emp = await sql.query("select * from employees where id = $1", [line.employeeId]);
        if (!emp[0]) throw new Error("Employee missing");
        const calc = computePayrollLine(line as never);
        if (Math.abs(calc.gross - (calc.finalSalary + money(line.deduction1Amount) + money(line.deduction2Amount))) > 0.05)
          throw new Error(`Payroll line for ${asStr((emp[0] as AnyData).name)} does not balance (gross vs net + deductions).`);
        const exp = asStr((emp[0] as AnyData).expense_account_code || AC.SALARY_EXP);
        const pay = asStr((emp[0] as AnyData).payable_account_code || AC.SALARY_PAY);
        const advAcc = asStr((emp[0] as AnyData).advances_account_code || AC.EMP_ADVANCES);
        const lineId = nid();
        await sql.query(
          `insert into payroll_run_lines (
            id, payroll_run_id, employee_id, basic_salary, other_allowances, worked_days, ot_rate, ot_hours,
            ot_amount, bonus, deduction1_desc, deduction1_amount, deduction2_desc, deduction2_amount, final_salary,
            expense_account_code, payable_account_code, advances_account_code
          ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [
            lineId,
            data.id,
            line.employeeId,
            money(line.basicSalary),
            money(line.otherAllowances),
            calc.workedDays,
            money(line.otRate),
            money(line.otHours),
            calc.otAmount,
            money(line.bonus),
            line.deduction1Desc || null,
            money(line.deduction1Amount),
            line.deduction2Desc || null,
            money(line.deduction2Amount),
            calc.finalSalary,
            exp,
            pay,
            advAcc,
          ],
        );
        expDebit.set(exp, money((expDebit.get(exp) || 0) + calc.gross));
        payCredit.set(pay, money((payCredit.get(pay) || 0) + calc.finalSalary));
        snapshots.push({
          lineId,
          empId: String(line.employeeId),
          calc,
          line,
          emp: emp[0] as AnyData,
        });
      }
      for (const snap of snapshots) {
        let remain = money(snap.line.deduction1Amount);
        const sources = await listOutstanding(sql, snap.empId);
        for (const src of sources) {
          if (remain < moneyHalfUnit()) break;
          try {
            await sql.query("select id from employee_advances where id = $1 for update", [src.id]);
          } catch {
            /* pglite may not support FOR UPDATE */
          }
          const live = await outstandingOf(sql, src.id);
          const take = money(Math.min(live, remain));
          if (take < moneyHalfUnit()) continue;
          await sql.query(
            `insert into advance_recoveries (id, employee_advance_id, payroll_run_id, payroll_run_line_id, amount_recovered)
             values ($1,$2,$3,$4,$5)`,
            [nid(), src.id, data.id, snap.lineId, take],
          );
          if (src.type === "advance") {
            const acc = asStr(snap.emp.advances_account_code || AC.EMP_ADVANCES);
            advCredit.set(acc, money((advCredit.get(acc) || 0) + take));
          } else otherDeductions = money(otherDeductions + take);
          remain = money(remain - take);
        }
        if (remain > moneyHalfUnit()) otherDeductions = money(otherDeductions + remain);
        otherDeductions = money(otherDeductions + money(snap.line.deduction2Amount));
      }
      const lines: JournalLineInput[] = [];
      for (const [code, amt] of expDebit)
        if (amt > moneyHalfUnit())
          lines.push({
            code,
            debit: amt,
            narration: "Gross salaries",
          });
        else if (amt < -moneyHalfUnit())
          lines.push({
            code,
            credit: money(-amt),
            narration: "Gross salaries",
          });
      for (const [code, amt] of advCredit)
        if (amt > moneyHalfUnit())
          lines.push({
            code,
            credit: amt,
            narration: "Advance recovery",
          });
      if (otherDeductions > moneyHalfUnit())
        lines.push({
          code: AC.DED_RECOVERED,
          credit: otherDeductions,
          narration: "Deductions recovered",
        });
      for (const [code, amt] of payCredit)
        if (amt > moneyHalfUnit())
          lines.push({
            code,
            credit: amt,
            narration: "Salaries payable",
          });
        else if (amt < -moneyHalfUnit())
          lines.push({
            code,
            debit: money(-amt),
            narration: "Salaries payable",
          });
      const posted = await postJournalEntry(sql, {
        date: asStr((run[0] as AnyData).period_to).slice(0, 10),
        voucherType: "PAYROLL",
        refNo: asStr((run[0] as AnyData).run_no),
        narration: `Payroll ${asStr((run[0] as AnyData).run_no)} ${asStr((run[0] as AnyData).period_from).slice(0, 10)} – ${asStr((run[0] as AnyData).period_to).slice(0, 10)}`,
        sourceType: "PayrollRun",
        sourceId: String(data.id),
        createdBy: staff.name,
        lines,
      });
      await sql.query(`update payroll_runs set status='posted', journal_id=$1, posted_at=now(), posted_by=$2 where id=$3 and status='draft'`, [
        posted.id,
        staff.name,
        data.id,
      ]);
      const check = await sql.query("select status from payroll_runs where id = $1", [data.id]);
      if (asStr((check[0] as AnyData)?.status) !== "posted") throw new Error("Could not post (duplicate submit)");
      await writeAudit(sql, staff, {
        action: "POST_PAYROLL",
        entityType: "PayrollRun",
        entityId: String(data.id),
        entityNo: asStr((run[0] as AnyData).run_no),
      });
      return {
        ok: true,
        journalId: posted.id,
      };
    }));
  });

export const reversePayrollRun = createServerFn({ method: "POST", name: "payroll.reversePayrollRun" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "payroll", "delete");
    return withTx(sql, async () => {
      const run = await sql.query("select * from payroll_runs where id = $1", [data.id]);
      if (!run[0]) throw new Error("Run not found");
      if (asStr((run[0] as AnyData).status) !== "posted") throw new Error("Only posted runs can be reversed");
      const pays = await sql.query("select count(*)::int as n from employee_payments where payroll_run_id = $1", [data.id]);
      if (asNum((pays[0] as AnyData)?.n) > 0) throw new Error("Reverse salary payments on this run first");
      const journalId = asStr((run[0] as AnyData).journal_id);
      let reverseId: string | null = null;
      if (journalId) {
        const rev = await reversePostedJournal(sql, journalId);
        reverseId = rev?.id || null;
      }
      await reverseJournalBySource(sql, "PayrollRun", data.id);
      await sql.query("delete from advance_recoveries where payroll_run_id = $1", [data.id]);
      await sql.query(`update payroll_runs set status='reversed', reversed_at=now(), reversed_by=$1, reverse_journal_id=$2 where id=$3`, [
        staff.name,
        reverseId,
        data.id,
      ]);
      await writeAudit(sql, staff, {
        action: "REVERSE_PAYROLL",
        entityType: "PayrollRun",
        entityId: data.id,
        entityNo: asStr((run[0] as AnyData).run_no),
      });
      return { ok: true };
    });
  });

export const deletePayrollRun = createServerFn({ method: "POST", name: "payroll.deletePayrollRun" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string; password?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "payroll", "delete");
    return withTx(sql, async () => {
      const run = await sql.query("select * from payroll_runs where id = $1", [data.id]);
      if (!run[0]) throw new Error("Run not found");
      const status = asStr((run[0] as AnyData).status);
      const pays = await sql.query("select count(*)::int as n from employee_payments where payroll_run_id = $1", [data.id]);
      if (asNum((pays[0] as AnyData)?.n) > 0) throw new Error("Reverse salary payments on this run first");
      if (status === "posted") {
        const journalId = asStr((run[0] as AnyData).journal_id);
        if (journalId) await reversePostedJournal(sql, journalId);
        await reverseJournalBySource(sql, "PayrollRun", data.id);
        await sql.query("delete from advance_recoveries where payroll_run_id = $1", [data.id]);
      }
      await sql.query("delete from payroll_run_lines where payroll_run_id = $1", [data.id]);
      await sql.query("delete from payroll_runs where id = $1", [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_PAYROLL",
        entityType: "PayrollRun",
        entityId: data.id,
        entityNo: asStr((run[0] as AnyData).run_no),
      });
      return { ok: true };
    });
  });

export const listEmployeePayments = createServerFn({ method: "GET", name: "payroll.listEmployeePayments" })
  .middleware([authMiddleware])
  .validator((d?: { sortBy?: string; sortDir?: string }) => ({
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "employeePayments", "view");
    await ensurePayrollSchema(sql);
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "p.payment_no", kind: "doc" },
      date: { sql: "p.payment_date", kind: "date" },
      employee: { sql: "e.name", kind: "text" },
      run: { sql: "r.run_no", kind: "doc" },
      amount: { sql: "p.amount", kind: "number" },
    }, "p.payment_date desc nulls last, p.payment_no desc nulls last, p.id asc");
    return (
      await sql.query(
        `select p.*, e.name as employee_name, e.employee_code, r.run_no
       from employee_payments p
       join employees e on e.id = p.employee_id
       left join payroll_runs r on r.id = p.payroll_run_id
       order by ${order} limit 200`,
      )
    ).map((r) => ({
      id: asStr((r as AnyData).id),
      paymentNo: asStr((r as AnyData).payment_no),
      employeeId: asStr((r as AnyData).employee_id),
      employeeName: asStr((r as AnyData).employee_name),
      employeeCode: asStr((r as AnyData).employee_code),
      payrollRunId: (r as AnyData).payroll_run_id ? asStr((r as AnyData).payroll_run_id) : "",
      runNo: (r as AnyData).run_no ? asStr((r as AnyData).run_no) : "",
      paymentDate: asStr((r as AnyData).payment_date).slice(0, 10),
      amount: asNum((r as AnyData).amount),
      paymentMethod: asStr((r as AnyData).payment_method),
      cashAccount: (r as AnyData).cash_account ? asStr((r as AnyData).cash_account) : "",
    }));
  });

export const saveEmployeePayment = createServerFn({ method: "POST", name: "payroll.saveEmployeePayment" })
  .middleware([authMiddleware])
  .validator((d: AnyData) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePayrollSchema(sql);
    const staff = await requireModule(sql, context.userId, "employeePayments", "add");
    const employeeId = String(data.employeeId || "");
    const amount = money(data.amount);
    if (!employeeId || amount <= 0) throw new Error("Employee and amount required");
    return withDocSave(
      `emp-payment-new:${employeeId}:${amount}:${String(data.paymentDate || "")}:${String(data.payrollRunId || "")}`,
      () => withTx(sql, async () => {
      const emp = await sql.query("select * from employees where id = $1", [employeeId]);
      if (!emp[0]) throw new Error("Employee not found");
      const id = nid();
      const date = String(data.paymentDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const method = String(data.paymentMethod || "BANK_TRANSFER");
      const cashLabel = String(data.cashAccount || "");
      const cashCode = await resolveCashCode(sql, cashLabel, method, "out");
      const payable = asStr((emp[0] as AnyData).payable_account_code || AC.SALARY_PAY);
      let no: string;
      const assigned = await insertRetryingDocNo(
        sql,
        {
          nextField: "next_emp_payment_no",
          prefixField: "emp_payment_prefix",
          defaultPrefix: "EP/",
          label: "Salary payment",
        },
        async (docNo) => {
          no = docNo;
          const posted = await postJournalEntry(sql, {
            date,
            voucherType: "EMP_PAYMENT",
            refNo: docNo,
            narration: `Salary payment ${docNo} — ${asStr((emp[0] as AnyData).name)}`,
            sourceType: "EmployeePayment",
            sourceId: id,
            createdBy: staff.name,
            lines: [
              {
                code: payable,
                debit: amount,
                narration: "Salaries payable",
              },
              {
                code: cashCode,
                credit: amount,
                narration: "Bank/Cash",
              },
            ],
          });
          await sql.query(
            `insert into employee_payments (
          id, payment_no, employee_id, payroll_run_id, payment_date, amount, payment_method, cash_account, journal_id, notes, created_by
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [id, docNo, employeeId, data.payrollRunId || null, date, amount, method, cashLabel || null, posted.id, data.notes || null, staff.name],
          );
        },
      );
      no = assigned.no;
      await writeAudit(sql, staff, {
        action: "CREATE_EMP_PAYMENT",
        entityType: "EmployeePayment",
        entityId: id,
        entityNo: no,
        amount,
        customerName: asStr((emp[0] as AnyData).name),
      });
      return {
        id,
        paymentNo: no,
      };
    }));
  });

export const deleteEmployeePayment = createServerFn({ method: "POST", name: "payroll.deleteEmployeePayment" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "employeePayments", "delete");
    const row = await sql.query("select * from employee_payments where id = $1", [data.id]);
    if (!row[0]) throw new Error("Not found");
    return withTx(sql, async () => {
      await reverseJournalBySource(sql, "EmployeePayment", data.id);
      await sql.query("delete from employee_payments where id = $1", [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_EMP_PAYMENT",
        entityType: "EmployeePayment",
        entityId: data.id,
        entityNo: asStr((row[0] as AnyData).payment_no),
      });
      return { ok: true };
    });
  });

export const employeePayables = createServerFn({ method: "GET", name: "payroll.employeePayables" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; payrollRunId?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "employeePayments", "view");
    await ensurePayrollSchema(sql);
    const earnedRows = await sql.query<{ n: number }>(
      `select coalesce(sum(l.final_salary),0)::float as n
       from payroll_run_lines l join payroll_runs r on r.id = l.payroll_run_id
       where l.employee_id = $1 and r.status = 'posted'`,
      [data.employeeId],
    );
    const paidRows = await sql.query<{ n: number }>(
      `select coalesce(sum(amount),0)::float as n from employee_payments where employee_id = $1`,
      [data.employeeId],
    );
    const earned = asNum(earnedRows[0]?.n);
    const paid = asNum(paidRows[0]?.n);
    let runEarned = 0;
    let runPaid = 0;
    if (data.payrollRunId) {
      const re = await sql.query<{ n: number }>(
        `select coalesce(sum(final_salary),0)::float as n from payroll_run_lines where employee_id = $1 and payroll_run_id = $2`,
        [data.employeeId, data.payrollRunId],
      );
      const rp = await sql.query<{ n: number }>(
        `select coalesce(sum(amount),0)::float as n from employee_payments where employee_id = $1 and payroll_run_id = $2`,
        [data.employeeId, data.payrollRunId],
      );
      runEarned = asNum(re[0]?.n);
      runPaid = asNum(rp[0]?.n);
    }
    return {
      earned,
      paid,
      outstanding: money(earned - paid),
      runEarned,
      runPaid,
      runOutstanding: money(runEarned - runPaid),
    };
  });

export const employeeSalaryStatement = createServerFn({ method: "GET", name: "payroll.employeeSalaryStatement" })
  .middleware([authMiddleware])
  .validator((d: { employeeId: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "employees", "view");
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Salary statements are restricted to the administrator.");
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    await ensurePayrollSchema(sql);
    const emp = await sql.query<Record<string, unknown>>("select * from employees where id = $1", [data.employeeId]);
    if (!emp[0]) throw new Error("Employee not found");
    const runs = await sql.query<Record<string, unknown>>(
      `select r.run_no, r.period_from, r.period_to, r.status, l.worked_days, l.ot_hours, l.final_salary, l.basic_salary
       from payroll_run_lines l join payroll_runs r on r.id = l.payroll_run_id
       where l.employee_id = $1 order by r.period_from desc`,
      [data.employeeId],
    );
    const pays = await sql.query<Record<string, unknown>>(
      `select p.payment_no, p.payment_date, p.amount, p.payment_method, r.run_no
       from employee_payments p left join payroll_runs r on r.id = p.payroll_run_id
       where p.employee_id = $1 order by p.payment_date desc`,
      [data.employeeId],
    );
    const earned = runs.filter((r) => asStr(r.status) === "posted").reduce((s, r) => s + asNum(r.final_salary), 0);
    const paid = pays.reduce((s, r) => s + asNum(r.amount), 0);
    return {
      employee: {
        id: asStr(emp[0].id),
        name: asStr(emp[0].name),
        employeeCode: asStr(emp[0].employee_code),
        designation: emp[0].designation ? asStr(emp[0].designation) : "",
      },
      runs: runs.map((r) => ({
        runNo: asStr(r.run_no),
        from: asStr(r.period_from).slice(0, 10),
        to: asStr(r.period_to).slice(0, 10),
        status: asStr(r.status),
        workedDays: asNum(r.worked_days),
        otHours: asNum(r.ot_hours),
        basicSalary: asNum(r.basic_salary),
        finalSalary: asNum(r.final_salary),
      })),
      payments: pays.map((r) => ({
        paymentNo: asStr(r.payment_no),
        date: asStr(r.payment_date).slice(0, 10),
        amount: asNum(r.amount),
        method: asStr(r.payment_method),
        runNo: r.run_no ? asStr(r.run_no) : "",
      })),
      earned,
      paid,
      outstanding: money(earned - paid),
    };
  });

export const payrollReports = createServerFn({ method: "GET", name: "payroll.payrollReports" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    await ensurePayrollSchema(sql);
    const from = String(data.from || "").slice(0, 10);
    const to = String(data.to || "").slice(0, 10);
    const empty = { from, to, summary: [] as SummaryRow[], salary: [] as SalaryRow[], payments: [] as PayRow[], deductions: [] as DedRow[], accounts: [] as AccRow[] };
    try {
      const lines = await sql.query<Record<string, unknown>>(
        `select e.name as employee_name, e.employee_code, e.id as employee_id,
                l.basic_salary, l.other_allowances, l.ot_amount, l.bonus,
                l.deduction1_desc, l.deduction1_amount, l.deduction2_desc, l.deduction2_amount,
                l.final_salary, l.expense_account_code, l.payable_account_code, l.advances_account_code,
                r.id as run_id, r.run_no, r.period_from, r.period_to
         from payroll_run_lines l
         join payroll_runs r on r.id = l.payroll_run_id
         join employees e on e.id = l.employee_id
         where r.status = 'posted' and r.period_to >= $1 and r.period_from <= $2
         order by e.name, r.period_from`,
        [from, to],
      );
      const pays = await sql.query<Record<string, unknown>>(
        `select p.id, p.payment_no, p.payment_date, p.amount, p.payment_method, p.cash_account,
                e.name as employee_name, r.run_no,
                coalesce(l.basic_salary, 0) as basic_salary,
                coalesce(l.other_allowances, 0) + coalesce(l.ot_amount, 0) + coalesce(l.bonus, 0) as allowances,
                coalesce(l.deduction1_amount, 0) + coalesce(l.deduction2_amount, 0) as deductions,
                coalesce(l.final_salary, p.amount) as net_salary
         from employee_payments p
         join employees e on e.id = p.employee_id
         left join payroll_runs r on r.id = p.payroll_run_id
         left join payroll_run_lines l on l.payroll_run_id = r.id and l.employee_id = e.id
         where p.payment_date >= $1 and p.payment_date <= $2
         order by p.payment_date, p.payment_no`,
        [from, to],
      );
      let recovered: Record<string, unknown>[] = [];
      try {
        recovered = await sql.query<Record<string, unknown>>(
          `select e.advances_account_code as code, sum(ar.amount_recovered) as amount
           from advance_recoveries ar
           join payroll_runs r on r.id = ar.payroll_run_id
           join payroll_run_lines l on l.id = ar.payroll_run_line_id
           join employees e on e.id = l.employee_id
           where r.status = 'posted' and r.period_to >= $1 and r.period_from <= $2
           group by e.advances_account_code`,
          [from, to],
        );
      } catch {
        recovered = [];
      }
      const names = await sql.query<Record<string, unknown>>("select code, name from accounts");
      const nameOf = new Map(names.map((a) => [asStr(a.code), asStr(a.name)]));
      const summary = lines.map((r) => {
        const basic = asNum(r.basic_salary);
        const allowances = money(asNum(r.other_allowances) + asNum(r.ot_amount) + asNum(r.bonus));
        const deductions = money(asNum(r.deduction1_amount) + asNum(r.deduction2_amount));
        return {
          employee: asStr(r.employee_name),
          code: asStr(r.employee_code),
          basic,
          allowances,
          deductions,
          net: asNum(r.final_salary),
          gross: money(basic + allowances),
        };
      });
      const salary = lines.map((r) => ({
        employee: asStr(r.employee_name),
        runNo: asStr(r.run_no),
        runId: asStr(r.run_id),
        from: asStr(r.period_from).slice(0, 10),
        to: asStr(r.period_to).slice(0, 10),
        basic: asNum(r.basic_salary),
        allowances: money(asNum(r.other_allowances) + asNum(r.ot_amount) + asNum(r.bonus)),
        deductions: money(asNum(r.deduction1_amount) + asNum(r.deduction2_amount)),
        net: asNum(r.final_salary),
      }));
      const payments = pays.map((r) => ({
        id: asStr(r.id),
        paymentNo: asStr(r.payment_no),
        date: asStr(r.payment_date).slice(0, 10),
        employee: asStr(r.employee_name),
        runNo: asStr(r.run_no),
        gross: money(asNum(r.basic_salary) + asNum(r.allowances)),
        deductions: asNum(r.deductions),
        net: asNum(r.amount),
        account: asStr(r.cash_account),
        method: asStr(r.payment_method),
      }));
      const deductions: DedRow[] = [];
      for (const r of lines) {
        if (asNum(r.deduction1_amount) > 0.004) {
          deductions.push({ employee: asStr(r.employee_name), description: asStr(r.deduction1_desc) || "Deduction", amount: asNum(r.deduction1_amount), runNo: asStr(r.run_no) });
        }
        if (asNum(r.deduction2_amount) > 0.004) {
          deductions.push({ employee: asStr(r.employee_name), description: asStr(r.deduction2_desc) || "Deduction", amount: asNum(r.deduction2_amount), runNo: asStr(r.run_no) });
        }
      }
      const acc = new Map<string, { code: string; name: string; debit: number; credit: number }>();
      const bump = (code: string, debit: number, credit: number) => {
        const key = code || "";
        if (!key) return;
        const row = acc.get(key) || { code: key, name: nameOf.get(key) || key, debit: 0, credit: 0 };
        row.debit = money(row.debit + debit);
        row.credit = money(row.credit + credit);
        acc.set(key, row);
      };
      for (const r of lines) {
        const gross = money(asNum(r.basic_salary) + asNum(r.other_allowances) + asNum(r.ot_amount) + asNum(r.bonus));
        bump(asStr(r.expense_account_code), gross, 0);
        bump(asStr(r.payable_account_code), 0, asNum(r.final_salary));
      }
      for (const r of recovered) bump(asStr(r.code), 0, asNum(r.amount));
      return { from, to, summary, salary, payments, deductions, accounts: [...acc.values()].filter((a) => a.debit > 0.004 || a.credit > 0.004) };
    } catch {
      return empty;
    }
  });

type SummaryRow = { employee: string; code: string; basic: number; allowances: number; deductions: number; net: number; gross: number };
type SalaryRow = { employee: string; runNo: string; runId: string; from: string; to: string; basic: number; allowances: number; deductions: number; net: number };
type PayRow = { id: string; paymentNo: string; date: string; employee: string; runNo: string; gross: number; deductions: number; net: number; account: string; method: string };
type DedRow = { employee: string; description: string; amount: number; runNo: string };
type AccRow = { code: string; name: string; debit: number; credit: number };

