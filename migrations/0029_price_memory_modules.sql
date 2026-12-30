-- Additive only. Price memory is off until Inventory settings turns it on.
-- Module switches default to on (missing JSON key). Export-to-Excel for Admin defaults off.
alter table settings add column if not exists price_memory_enabled boolean not null default false;
alter table settings add column if not exists module_flags text not null default '{}';
alter table settings add column if not exists export_admin_flags text not null default '{}';

create table if not exists receipt_allocations (
  id text primary key,
  receipt_id text not null,
  invoice_id text not null,
  amount double precision not null default 0
);
create index if not exists receipt_alloc_receipt_idx on receipt_allocations (receipt_id);
create index if not exists receipt_alloc_invoice_idx on receipt_allocations (invoice_id);

create table if not exists vendor_payment_allocations (
  id text primary key,
  payment_id text not null,
  purchase_id text not null,
  amount double precision not null default 0
);
create index if not exists vp_alloc_payment_idx on vendor_payment_allocations (payment_id);
create index if not exists vp_alloc_purchase_idx on vendor_payment_allocations (purchase_id);

create index if not exists invoice_items_item_idx on invoice_items (item_id);
create index if not exists purchase_items_item_idx on purchase_items (item_id);
