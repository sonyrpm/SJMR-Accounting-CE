import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { asNum } from "@/lib/app-db";

const PAYROLL_AC = {
  SALARY_EXP: "11003",
  SALARY_PAY: "5001",
  EMP_ADVANCES: "2001",
  DED_RECOVERED: "10005",
} as const;

export const PAYROLL_ACCOUNTS = [
  { code: PAYROLL_AC.SALARY_EXP, name: "Salaries & Wages Expense", type: "EXPENSE" },
  { code: PAYROLL_AC.SALARY_PAY, name: "Salaries Payable", type: "LIABILITY" },
  { code: PAYROLL_AC.EMP_ADVANCES, name: "Employee Advances", type: "ASSET" },
  { code: PAYROLL_AC.DED_RECOVERED, name: "Deductions Recovered", type: "REVENUE" },
] as const;

async function tryExec(sql: Sql, text: string) {
  try {
    await sql.query(text);
  } catch {
    /* already exists */
  }
}

export async function ensurePayrollSchema(sql: Sql) {
  const stmts = [
    "alter table settings add column if not exists employee_prefix text not null default 'EMP/'",
    "alter table settings add column if not exists advance_prefix text not null default 'ADV/'",
    "alter table settings add column if not exists payroll_prefix text not null default 'PR/'",
    "alter table settings add column if not exists emp_payment_prefix text not null default 'EP/'",
    "alter table settings add column if not exists next_employee_no integer not null default 1",
    "alter table settings add column if not exists next_advance_no integer not null default 1",
    "alter table settings add column if not exists next_payroll_no integer not null default 1",
    "alter table settings add column if not exists next_emp_payment_no integer not null default 1",
    "alter table settings add column if not exists hi_sec_pin text",
    `create table if not exists employees (
      id text primary key, employee_code text not null unique, name text not null, designation text,
      basic_salary double precision not null default 0, other_allowances double precision not null default 0,
      ot_rate double precision not null default 0, bank_name text, iban text, join_date date,
      status text not null default 'active', expense_account_code text not null default '11003',
      payable_account_code text not null default '5001', advances_account_code text not null default '2001',
      duty_from text not null default '08:00', duty_to text not null default '19:00',
      rest_from text not null default '13:00', rest_to text not null default '15:00',
      normal_hours double precision not null default 9, default_deduction_hours double precision not null default 1,
      no_overtime boolean not null default false,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now())`,
    `create table if not exists company_holidays (
      id text primary key, holiday_date date not null unique, name text not null)`,
    `create table if not exists employee_timesheets (
      id text primary key, employee_id text not null, work_date date not null,
      duty_from text, duty_to text, rest_from text, rest_to text, time_in text, time_out text,
      no_rest boolean not null default false, deduction_minutes integer not null default 0,
      normal_minutes integer not null default 540, worked_minutes integer not null default 0,
      overtime_minutes integer not null default 0, day_type text not null default 'normal', remarks text,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      unique (employee_id, work_date))`,
    `create table if not exists employee_advances (
      id text primary key, advance_no text not null unique, employee_id text not null,
      type text not null, amount double precision not null, description text, entry_date date not null,
      entry_datetime timestamptz not null default now(), posting_status text not null default 'draft',
      posted_at timestamptz, posted_by text, journal_id text, cash_account text,
      created_at timestamptz not null default now())`,
    `create table if not exists payroll_runs (
      id text primary key, run_no text not null unique, period_from date not null, period_to date not null,
      status text not null default 'draft', journal_id text, posted_at timestamptz, posted_by text,
      reversed_at timestamptz, reversed_by text, reverse_journal_id text, notes text,
      created_at timestamptz not null default now())`,
    `create table if not exists payroll_run_lines (
      id text primary key, payroll_run_id text not null, employee_id text not null,
      basic_salary double precision not null default 0, other_allowances double precision not null default 0,
      worked_days double precision not null default 30, ot_rate double precision not null default 0,
      ot_hours double precision not null default 0, ot_amount double precision not null default 0,
      bonus double precision not null default 0, deduction1_desc text, deduction1_amount double precision not null default 0,
      deduction2_desc text, deduction2_amount double precision not null default 0, final_salary double precision not null default 0,
      expense_account_code text not null, payable_account_code text not null, advances_account_code text not null,
      unique (payroll_run_id, employee_id))`,
    `create table if not exists advance_recoveries (
      id text primary key, employee_advance_id text not null, payroll_run_id text not null,
      payroll_run_line_id text not null, amount_recovered double precision not null,
      recovered_at timestamptz not null default now())`,
    `create table if not exists employee_payments (
      id text primary key, payment_no text not null unique, employee_id text not null,
      payroll_run_id text, payment_date date not null, amount double precision not null,
      payment_method text not null default 'BANK_TRANSFER', cash_account text, journal_id text,
      notes text, created_by text, created_at timestamptz not null default now())`,
  ];
  for (const s of stmts) await tryExec(sql, s);
  await tryExec(sql, "alter table employees add column if not exists no_overtime boolean not null default false");
  await tryExec(sql, "alter table employees alter column default_deduction_hours set default 1");
  await tryExec(sql, "alter table employees alter column rest_to set default '15:00'");
}

export async function ensurePayrollAccounts(sql: Sql) {
  await sql.query(`update accounts set name = 'Salaries & Wages Expense', is_system = true where code = '11003'`);
  await sql.query(`update accounts set name = 'Salaries Payable', is_system = true where code = '5001'`);
  for (const a of PAYROLL_ACCOUNTS) {
    const found = await sql.query<{ id: string }>("select id from accounts where code = $1", [a.code]);
    if (!found[0]) {
      await sql.query(
        `insert into accounts (id, code, name, type, is_system, is_active) values ($1,$2,$3,$4,true,true)`,
        [nid(), a.code, a.name, a.type],
      );
    }
  }
}

export async function seedPayrollDemo(sql: Sql) {
  await ensurePayrollSchema(sql);
  await ensurePayrollAccounts(sql);
  const n = await sql.query<{ n: number }>("select count(*)::int as n from employees");
  if (asNum(n[0]?.n) > 0) return;
  await sql.query(
    `insert into employees (
      id, employee_code, name, designation, basic_salary, other_allowances, ot_rate,
      bank_name, iban, join_date, status, duty_from, duty_to, rest_from, rest_to, normal_hours, default_deduction_hours, no_overtime
    ) values
      ('emp-demo-1','EMP/0001','Mohammed Hassan','RO Technician',3000,200,20,'ADCB','AE070331234567890123456','2025-01-12','active','08:00','19:00','13:00','15:00',9,1,false),
      ('emp-demo-2','EMP/0002','Fatima Ali','Office Administrator',4500,500,25,'ADCB','AE070339998887776665544','2024-06-01','active','08:00','18:00','13:00','15:00',8,1,true)`,
  );
  await sql.query(
    `insert into company_holidays (id, holiday_date, name) values
      ('hol-nd-1','2026-12-02','National Day'),
      ('hol-nd-2','2026-12-03','National Day Holiday')
     on conflict (holiday_date) do nothing`,
  );
  await sql.query("update settings set next_employee_no = 3 where id = 'company'");
}
