create table if not exists tax_rates (
  id text primary key,
  name text not null,
  rate double precision not null default 0,
  type text not null default 'Other',
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists tax_rates_name_uidx on tax_rates (upper(name));

create table if not exists tax_groups (
  id text primary key,
  name text not null,
  rate_ids text not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table invoices add column if not exists vat_rate_pct double precision;
alter table invoices add column if not exists tax_rate_id text;
alter table proformas add column if not exists vat_rate_pct double precision;
alter table proformas add column if not exists tax_rate_id text;
alter table quotations add column if not exists vat_rate_pct double precision;
alter table quotations add column if not exists tax_rate_id text;
alter table purchases add column if not exists vat_rate_pct double precision;
alter table purchases add column if not exists tax_rate_id text;
alter table settings add column if not exists place_of_supply boolean not null default false;

insert into tax_rates (id, name, rate, type, is_default, is_active)
select 'tax-vat5', 'VAT@5%', 5, 'Other', true, true
where not exists (select 1 from tax_rates);
insert into tax_rates (id, name, rate, type, is_default, is_active)
select 'tax-exempt', 'Exempt', 0, 'Other', false, true
where not exists (select 1 from tax_rates where id = 'tax-exempt');
insert into tax_rates (id, name, rate, type, is_default, is_active)
select 'tax-zero', 'VAT 0%', 0, 'Other', false, true
where not exists (select 1 from tax_rates where id = 'tax-zero');
