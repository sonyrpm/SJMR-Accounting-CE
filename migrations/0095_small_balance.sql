-- Fix 258: a small leftover on an invoice (for example 0.01 after a receipt) is settled as a small discount when a
-- receipt leaves it. Off by default; the limit is the largest leftover that is settled this way.
alter table settings add column if not exists small_balance_settle boolean not null default false;
alter table settings add column if not exists small_balance_limit double precision not null default 0.05;
