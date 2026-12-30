alter table invoices add column if not exists cash_account text;
alter table purchases add column if not exists cash_account text;
alter table debit_notes add column if not exists charge_type text not null default 'STOCK';
alter table stock_movements add column if not exists unit_cost double precision not null default 0;
alter table settings add column if not exists ledger_version integer not null default 0;
