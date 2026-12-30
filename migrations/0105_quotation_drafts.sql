alter table quotations alter column customer_id drop not null;
alter table quotations add column if not exists tax_pending text;
