create table if not exists jobs (
  id text primary key,
  company_id text not null default 'company',
  job_no text not null,
  name text not null,
  customer_id text,
  status text not null default 'Active',
  estimated_value double precision not null default 0,
  contract_value double precision not null default 0,
  description text,
  start_date date,
  billing_method text not null default 'both',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists jobs_no_company_uidx on jobs (company_id, job_no);

create table if not exists job_variations (
  id text primary key,
  company_id text not null default 'company',
  job_id text not null,
  variation_date date not null default current_date,
  amount double precision not null default 0,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists job_billing (
  id text primary key,
  company_id text not null default 'company',
  job_id text not null,
  invoice_id text,
  credit_note_id text,
  billing_percentage double precision not null default 0,
  billing_amount double precision not null default 0,
  billing_date date,
  status text not null default 'posted',
  sequence_no integer not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists job_billing_job_idx on job_billing (job_id);

create table if not exists job_hours (
  id text primary key,
  company_id text not null default 'company',
  job_id text not null,
  employee_name text,
  work_date date not null default current_date,
  hours double precision not null default 0,
  cost_rate double precision not null default 0,
  notes text,
  created_at timestamptz not null default now()
);

alter table settings add column if not exists job_work_enabled boolean not null default false;
alter table settings add column if not exists job_settings text not null default '{}';
alter table invoice_items add column if not exists job_id text;
alter table purchase_items add column if not exists job_id text;
alter table voucher_lines add column if not exists job_id text;
alter table credit_notes add column if not exists job_id text;
alter table debit_notes add column if not exists job_id text;
create index if not exists voucher_lines_job_idx on voucher_lines (job_id);
