-- Fix 667: each company's COH Excel send options (preview, routes per cash / bank account, recovery copies) and the log of every send.
alter table settings add column if not exists coh_options text not null default '';
create table if not exists coh_send_log (
  id text primary key,
  kind text not null default '',
  doc_id text not null default '',
  voucher_no text not null default '',
  party_name text not null default '',
  amount double precision not null default 0,
  account text not null default '',
  needle text not null default '',
  sheet text not null default '',
  target text not null default '',
  rows_written integer not null default 0,
  status text not null default '',
  message text not null default '',
  user_name text not null default '',
  created_at timestamptz default now()
);
create index if not exists coh_send_log_created_idx on coh_send_log (created_at);
