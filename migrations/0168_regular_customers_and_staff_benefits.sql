-- Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity. Everything is off until switched on; nothing is posted by this file.
create table if not exists price_lists (
      id text primary key,
      name text not null,
      pct numeric(9,4) not null default 0,
      is_active boolean not null default true,
      created_at timestamptz default now()
    );
create table if not exists price_list_items (
      id text primary key,
      list_id text not null,
      item_id text not null,
      price numeric(18,4) not null,
      updated_at timestamptz default now()
    );
create table if not exists repeat_invoices (
      id text primary key,
      customer_id text not null,
      title text not null default '',
      payload text not null,
      every_n integer not null default 1,
      every_unit text not null default 'MONTH',
      start_date date not null,
      next_date date not null,
      end_date date,
      is_active boolean not null default true,
      source_invoice_id text,
      created_by text,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    );
create table if not exists repeat_invoice_runs (
      id text primary key,
      plan_id text not null,
      due_date date not null,
      status text not null default 'MADE',
      invoice_id text,
      invoice_no text not null default '',
      amount numeric(18,3) not null default 0,
      made_by text,
      made_at timestamptz default now()
    );
create table if not exists payment_reminders (
      id text primary key,
      customer_id text not null,
      channel text not null,
      amount numeric(18,3) not null default 0,
      invoices integer not null default 0,
      body text not null default '',
      ok boolean not null default true,
      note text not null default '',
      sent_by text,
      sent_at timestamptz default now()
    );
create table if not exists employee_leaves (
      id text primary key,
      employee_id text not null,
      kind text not null,
      from_date date not null,
      to_date date not null,
      days numeric(9,2) not null default 0,
      note text not null default '',
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists staff_provisions (
      id text primary key,
      up_to date not null,
      journal_id text,
      gratuity numeric(18,3) not null default 0,
      leave_pay numeric(18,3) not null default 0,
      report text not null default '[]',
      status text not null default 'POSTED',
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists employee_settlements (
      id text primary key,
      employee_id text not null,
      last_day date not null,
      pay_date date not null,
      gratuity numeric(18,3) not null default 0,
      leave_pay numeric(18,3) not null default 0,
      net numeric(18,3) not null default 0,
      cash_account text not null default '',
      journal_id text,
      report text not null default '{}',
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists employee_settlement_recoveries (
      id text primary key,
      settlement_id text not null,
      employee_advance_id text not null,
      amount numeric(18,3) not null
    );
create unique index if not exists price_lists_name_uidx on price_lists (lower(name));
create unique index if not exists price_list_items_uidx on price_list_items (list_id, item_id);
create index if not exists repeat_invoices_next_idx on repeat_invoices (next_date) where is_active;
create unique index if not exists repeat_invoice_runs_uidx on repeat_invoice_runs (plan_id, due_date);
create index if not exists payment_reminders_customer_idx on payment_reminders (customer_id, sent_at);
create index if not exists employee_leaves_employee_idx on employee_leaves (employee_id, from_date);
create unique index if not exists employee_settlements_uidx on employee_settlements (employee_id);
create index if not exists employee_settlement_recoveries_idx on employee_settlement_recoveries (employee_advance_id);
alter table settings add column if not exists price_lists_on boolean not null default false;
alter table settings add column if not exists repeat_invoices_on boolean not null default false;
alter table settings add column if not exists reminders_on boolean not null default false;
alter table settings add column if not exists reminder_first_days integer not null default 3;
alter table settings add column if not exists reminder_again_days integer not null default 7;
alter table settings add column if not exists reminder_text text not null default '';
alter table settings add column if not exists staff_benefits_on boolean not null default false;
alter table settings add column if not exists staff_benefits text not null default '';
alter table customers add column if not exists price_list_id text;
alter table customers add column if not exists no_reminders boolean not null default false;
alter table employees add column if not exists leave_days numeric(9,2);
alter table employees add column if not exists leave_opening numeric(9,2) not null default 0;
alter table employees add column if not exists leave_opening_date date;
alter table employees add column if not exists left_date date;
