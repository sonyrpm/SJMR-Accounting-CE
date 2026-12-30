-- Employee payroll (SOHO). Additive only — never drop existing books tables.

alter table settings add column if not exists employee_prefix text not null default 'EMP/';
alter table settings add column if not exists advance_prefix text not null default 'ADV/';
alter table settings add column if not exists payroll_prefix text not null default 'PR/';
alter table settings add column if not exists emp_payment_prefix text not null default 'EP/';
alter table settings add column if not exists next_employee_no integer not null default 1;
alter table settings add column if not exists next_advance_no integer not null default 1;
alter table settings add column if not exists next_payroll_no integer not null default 1;
alter table settings add column if not exists next_emp_payment_no integer not null default 1;

create table if not exists employees (
  id text primary key,
  employee_code text not null unique,
  name text not null,
  designation text,
  basic_salary double precision not null default 0,
  other_allowances double precision not null default 0,
  ot_rate double precision not null default 0,
  bank_name text,
  iban text,
  join_date date,
  status text not null default 'active',
  expense_account_code text not null default '11003',
  payable_account_code text not null default '5001',
  advances_account_code text not null default '2001',
  duty_from text not null default '08:00',
  duty_to text not null default '19:00',
  rest_from text not null default '13:00',
  rest_to text not null default '14:00',
  normal_hours double precision not null default 9,
  default_deduction_hours double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists employees_status_idx on employees (status);

create table if not exists company_holidays (
  id text primary key,
  holiday_date date not null unique,
  name text not null
);

create table if not exists employee_timesheets (
  id text primary key,
  employee_id text not null references employees(id),
  work_date date not null,
  duty_from text,
  duty_to text,
  rest_from text,
  rest_to text,
  time_in text,
  time_out text,
  no_rest boolean not null default false,
  deduction_minutes integer not null default 0,
  normal_minutes integer not null default 540,
  worked_minutes integer not null default 0,
  overtime_minutes integer not null default 0,
  day_type text not null default 'normal',
  remarks text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (employee_id, work_date)
);
create index if not exists employee_timesheets_emp_date_idx on employee_timesheets (employee_id, work_date);

create table if not exists employee_advances (
  id text primary key,
  advance_no text not null unique,
  employee_id text not null references employees(id),
  type text not null,
  amount double precision not null,
  description text,
  entry_date date not null,
  entry_datetime timestamptz not null default now(),
  posting_status text not null default 'draft',
  posted_at timestamptz,
  posted_by text,
  journal_id text,
  cash_account text,
  created_at timestamptz not null default now()
);
create index if not exists employee_advances_emp_idx on employee_advances (employee_id, posting_status);

create table if not exists payroll_runs (
  id text primary key,
  run_no text not null unique,
  period_from date not null,
  period_to date not null,
  status text not null default 'draft',
  journal_id text,
  posted_at timestamptz,
  posted_by text,
  reversed_at timestamptz,
  reversed_by text,
  reverse_journal_id text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists payroll_run_lines (
  id text primary key,
  payroll_run_id text not null references payroll_runs(id),
  employee_id text not null references employees(id),
  basic_salary double precision not null default 0,
  other_allowances double precision not null default 0,
  worked_days double precision not null default 30,
  ot_rate double precision not null default 0,
  ot_hours double precision not null default 0,
  ot_amount double precision not null default 0,
  bonus double precision not null default 0,
  deduction1_desc text,
  deduction1_amount double precision not null default 0,
  deduction2_desc text,
  deduction2_amount double precision not null default 0,
  final_salary double precision not null default 0,
  expense_account_code text not null,
  payable_account_code text not null,
  advances_account_code text not null,
  unique (payroll_run_id, employee_id)
);
create index if not exists payroll_run_lines_run_idx on payroll_run_lines (payroll_run_id);

create table if not exists advance_recoveries (
  id text primary key,
  employee_advance_id text not null references employee_advances(id),
  payroll_run_id text not null references payroll_runs(id),
  payroll_run_line_id text not null references payroll_run_lines(id),
  amount_recovered double precision not null,
  recovered_at timestamptz not null default now()
);
create index if not exists advance_recoveries_adv_idx on advance_recoveries (employee_advance_id);

create table if not exists employee_payments (
  id text primary key,
  payment_no text not null unique,
  employee_id text not null references employees(id),
  payroll_run_id text references payroll_runs(id),
  payment_date date not null,
  amount double precision not null,
  payment_method text not null default 'BANK_TRANSFER',
  cash_account text,
  journal_id text,
  notes text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists employee_payments_emp_idx on employee_payments (employee_id);
