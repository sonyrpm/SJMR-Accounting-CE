alter table receipts add column if not exists print_balances jsonb;
alter table vendor_payments add column if not exists print_balances jsonb;
