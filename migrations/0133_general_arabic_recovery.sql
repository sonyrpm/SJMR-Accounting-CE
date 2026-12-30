-- Fix 645: General companies. general_arabic = Arabic may be used on General documents (Invoice Design switch, default off).
-- itc_recover_pct = share of a bill's input tax that is recovered when the company recovers only part of it (null = full / none).
alter table settings add column if not exists general_arabic boolean not null default false;
alter table purchases add column if not exists itc_recover_pct numeric;
