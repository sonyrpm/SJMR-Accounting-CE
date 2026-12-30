-- How this company shows its currency mark. Amounts already stored are not changed.
alter table settings add column if not exists currency_symbols_on boolean not null default true;
alter table settings add column if not exists currency_totals_only boolean not null default false;
alter table settings add column if not exists currency_symbol_scale integer not null default 100;
