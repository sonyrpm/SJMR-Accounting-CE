alter table invoice_items add column if not exists tax_rate_id text;
alter table invoice_items add column if not exists tax_rate_name text;
alter table invoice_items add column if not exists tax_rate_value double precision;
alter table proforma_items add column if not exists tax_rate_id text;
alter table proforma_items add column if not exists tax_rate_name text;
alter table proforma_items add column if not exists tax_rate_value double precision;
alter table quotation_items add column if not exists tax_rate_id text;
alter table quotation_items add column if not exists tax_rate_name text;
alter table quotation_items add column if not exists tax_rate_value double precision;
alter table purchase_items add column if not exists tax_rate_id text;
alter table purchase_items add column if not exists tax_rate_name text;
alter table purchase_items add column if not exists tax_rate_value double precision;
alter table purchase_order_items add column if not exists tax_rate_id text;
alter table purchase_order_items add column if not exists tax_rate_name text;
alter table purchase_order_items add column if not exists tax_rate_value double precision;

create table if not exists places_of_supply (
  id text primary key,
  name text not null,
  code text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists places_of_supply_name_uidx on places_of_supply (upper(name));

alter table invoices add column if not exists place_of_supply_id text;
alter table invoices add column if not exists place_of_supply_name text;
alter table proformas add column if not exists place_of_supply_id text;
alter table proformas add column if not exists place_of_supply_name text;
alter table quotations add column if not exists place_of_supply_id text;
alter table quotations add column if not exists place_of_supply_name text;
alter table delivery_notes add column if not exists place_of_supply_id text;
alter table delivery_notes add column if not exists place_of_supply_name text;
alter table credit_notes add column if not exists place_of_supply_id text;
alter table credit_notes add column if not exists place_of_supply_name text;
alter table debit_notes add column if not exists place_of_supply_id text;
alter table debit_notes add column if not exists place_of_supply_name text;

insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-auh', 'Abu Dhabi', 'AUH', true, 1 where not exists (select 1 from places_of_supply);
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-dxb', 'Dubai', 'DXB', true, 2 where not exists (select 1 from places_of_supply where id = 'place-dxb');
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-shj', 'Sharjah', 'SHJ', true, 3 where not exists (select 1 from places_of_supply where id = 'place-shj');
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-ajm', 'Ajman', 'AJM', true, 4 where not exists (select 1 from places_of_supply where id = 'place-ajm');
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-uaq', 'Umm Al Quwain', 'UAQ', true, 5 where not exists (select 1 from places_of_supply where id = 'place-uaq');
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-rak', 'Ras Al Khaimah', 'RAK', true, 6 where not exists (select 1 from places_of_supply where id = 'place-rak');
insert into places_of_supply (id, name, code, is_active, sort_order)
select 'place-fuj', 'Fujairah', 'FUJ', true, 7 where not exists (select 1 from places_of_supply where id = 'place-fuj');
