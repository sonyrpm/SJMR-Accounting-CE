alter table petty_cash_entries add column if not exists purchase_id text;
alter table petty_cash_entries add column if not exists bill_pending boolean default false;
alter table petty_cash_entries add column if not exists payment_id text;
alter table petty_cash_entries add column if not exists receipt_file text;
create unique index if not exists petty_cash_purchase_idx on petty_cash_entries(purchase_id);
create unique index if not exists petty_cash_payment_idx on petty_cash_entries(payment_id);
alter table petty_cash_people add column if not exists float_limit numeric(18,3);
alter table petty_cash_people add column if not exists opening_voucher text;
create table if not exists petty_cash_controls (id text primary key, value text not null);
