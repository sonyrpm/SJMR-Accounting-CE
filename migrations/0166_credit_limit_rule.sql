-- Fix 934: what happens when an invoice takes a customer above the credit limit (Settings > Sales & purchases).
-- SHOW = only show it, as before; WARN = ask first; STOP = only a person with the right may save it, with a written reason.
alter table settings add column if not exists credit_limit_rule text not null default 'SHOW';
alter table settings add column if not exists credit_overdue_on boolean not null default false;
alter table settings add column if not exists credit_overdue_days integer not null default 60;
alter table settings add column if not exists credit_count_cheques boolean not null default false;
