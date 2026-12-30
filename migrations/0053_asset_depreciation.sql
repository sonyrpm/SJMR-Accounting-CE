-- Dedicated accumulated depreciation link and residual value. Existing journals are not rewritten.

alter table accounts add column if not exists contra_account_id text;
alter table accounts add column if not exists fa_residual double precision not null default 0;

create table if not exists asset_dep_conversions (
  id text primary key,
  original_voucher_id text not null,
  original_line_id text not null default '',
  asset_id text not null default '',
  amount double precision not null default 0,
  reclass_voucher_id text not null default '',
  status text not null default '',
  created_at timestamptz default now()
);

create unique index if not exists asset_dep_conversions_live
  on asset_dep_conversions (original_voucher_id)
  where status = 'posted';
