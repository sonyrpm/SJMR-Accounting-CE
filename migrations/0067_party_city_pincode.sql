-- Fix 82 (India GST P7 + P8): city and PIN code of the company and of customers (the e-invoice file needs them).
-- Nullable and empty for every company that exists today; a UAE company never reads or writes them.
alter table settings add column if not exists city text;
alter table settings add column if not exists pincode text;
alter table customers add column if not exists city text;
alter table customers add column if not exists pincode text;
