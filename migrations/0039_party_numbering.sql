alter table settings add column if not exists customer_numbering text not null default 'auto';
alter table settings add column if not exists vendor_numbering text not null default 'auto';
