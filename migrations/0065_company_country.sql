-- Fix 71 (tax engine S7): which country / tax regime a company's books belong to, and how many decimals its currency uses.
-- Display only in this step: nothing reads these columns to calculate anything yet.
-- Every company that exists today is a UAE company, so existing rows become AE. Empty = not chosen (read as AE until the country step, S8).
alter table settings add column if not exists country_code text not null default '';
alter table settings add column if not exists tax_regime text not null default '';
alter table settings add column if not exists currency_decimals integer not null default 2;
update settings set country_code = 'AE' where country_code = '';
update settings set tax_regime = 'AE' where tax_regime = '';
