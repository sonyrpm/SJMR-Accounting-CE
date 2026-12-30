alter table invoices add column if not exists journal_id text;
alter table receipts add column if not exists journal_id text;
alter table credit_notes add column if not exists journal_id text;
alter table purchases add column if not exists journal_id text;
alter table vendor_payments add column if not exists journal_id text;
alter table debit_notes add column if not exists journal_id text;
