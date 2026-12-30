-- Fix 957 (General companies): withholding tax on receipts and vendor payments. discount_amount stays everything that was settled without
-- cash; wht_amount is the part of it that is tax kept back (wht_lines: tax, percent, amount, account; wht_certs: certificate numbers).
alter table receipts add column if not exists wht_amount numeric not null default 0;
alter table receipts add column if not exists wht_lines text;
alter table receipts add column if not exists wht_certs text;
alter table vendor_payments add column if not exists wht_amount numeric not null default 0;
alter table vendor_payments add column if not exists wht_lines text;
alter table vendor_payments add column if not exists wht_certs text;
