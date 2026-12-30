-- Accounting integrity: keep posted journals, unique voucher numbers, password flag.
-- Additive only. Existing invoices, receipts and balances are not rewritten.

alter table vouchers add column if not exists reversal_of text;
alter table vouchers add column if not exists reversed_by text;
create index if not exists vouchers_reversal_of_idx on vouchers (reversal_of);
create index if not exists vouchers_reversed_by_idx on vouchers (reversed_by);

alter table staff_users add column if not exists must_change_password boolean not null default false;
