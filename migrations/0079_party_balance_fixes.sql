-- Durable correction history and replay keys; keep existing rows in older company books.
create table if not exists party_balance_fixes (
  id text primary key,
  party_type text not null,
  party_id text not null,
  action text not null,
  amount double precision not null,
  fix_date date,
  journal_id text,
  reason text,
  old_balance double precision,
  new_balance double precision,
  created_by text,
  created_at timestamptz not null default now()
);
