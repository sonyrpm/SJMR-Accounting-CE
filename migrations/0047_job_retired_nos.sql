create table if not exists job_retired_nos (
  company_id text not null,
  job_no text not null,
  retired_at timestamptz not null default now(),
  primary key (company_id, job_no)
);
