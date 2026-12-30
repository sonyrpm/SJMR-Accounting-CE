create table if not exists inventory_categories (
  id text primary key,
  name text not null,
  prefix text not null,
  next_no integer not null default 1,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists inventory_categories_prefix_uidx on inventory_categories (upper(prefix));
create unique index if not exists inventory_categories_name_uidx on inventory_categories (upper(name));

create table if not exists inventory_units (
  id text primary key,
  name text not null,
  code text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists inventory_units_code_uidx on inventory_units (upper(code));

alter table items add column if not exists category_id text;
alter table settings add column if not exists allow_manual_item_code boolean not null default false;
alter table invoice_items add column if not exists unit_label text;
alter table proforma_items add column if not exists unit_label text;
alter table quotation_items add column if not exists unit_label text;
alter table purchase_items add column if not exists unit_label text;
alter table purchase_order_items add column if not exists unit_label text;
