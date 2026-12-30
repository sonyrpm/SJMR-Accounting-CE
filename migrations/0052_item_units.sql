-- Item-specific unit conversions. Existing stock quantities stay in the current base unit.
-- Old document lines are not given a factor. A missing snapshot still means factor 1.

create table if not exists item_units (
  id text primary key,
  company_id text not null default 'company',
  item_id text not null,
  unit_code text not null,
  factor_to_base numeric not null,
  is_base boolean not null default false,
  active boolean not null default true,
  sales_price numeric,
  purchase_price numeric,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);

create unique index if not exists item_units_active_uidx
  on item_units (item_id, upper(unit_code))
  where retired_at is null;

alter table items add column if not exists default_sales_unit text;
alter table items add column if not exists default_purchase_unit text;

alter table invoice_items add column if not exists unit_factor numeric;
alter table invoice_items add column if not exists base_qty numeric;
alter table proforma_items add column if not exists unit_factor numeric;
alter table proforma_items add column if not exists base_qty numeric;
alter table quotation_items add column if not exists unit_factor numeric;
alter table quotation_items add column if not exists base_qty numeric;
alter table purchase_items add column if not exists unit_factor numeric;
alter table purchase_items add column if not exists base_qty numeric;
alter table purchase_order_items add column if not exists unit_factor numeric;
alter table purchase_order_items add column if not exists base_qty numeric;
alter table delivery_note_items add column if not exists unit_label text;
alter table delivery_note_items add column if not exists unit_factor numeric;
alter table delivery_note_items add column if not exists base_qty numeric;

insert into item_units (id, company_id, item_id, unit_code, factor_to_base, is_base, active)
select 'base-' || id, 'company', id, unit, 1, true, true
from items
where coalesce(unit, '') <> ''
  and not exists (
    select 1 from item_units u
    where u.item_id = items.id and u.is_base = true and u.retired_at is null
  );
