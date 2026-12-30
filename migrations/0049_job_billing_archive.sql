create table if not exists job_billing_archive (
  id text primary key,
  company_id text not null,
  job_id text not null,
  invoice_id text,
  credit_note_id text,
  billing_percentage double precision not null default 0,
  billing_amount double precision not null default 0,
  billing_date date,
  status text not null,
  sequence_no integer not null default 1,
  created_at timestamptz,
  archived_at timestamptz not null default now(),
  reason text not null default ''
);

alter table jobs add column if not exists archived_at timestamptz;
