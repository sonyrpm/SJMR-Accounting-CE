alter table petty_cash_entries add column if not exists purchase_bill boolean not null default false;
alter table petty_cash_entries add column if not exists bill_number text not null default '';
