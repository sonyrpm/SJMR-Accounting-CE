-- Fix 646: tax codes of a General company. Each rate row is a tax code version: code, label for customers, category (standard, reduced,
-- zero, exempt, out_of_scope), where it may be used (both, sales, purchases), authority, exemption reason, valid dates. All nullable.
alter table tax_rates add column if not exists code text;
alter table tax_rates add column if not exists label text;
alter table tax_rates add column if not exists category text;
alter table tax_rates add column if not exists scope text;
alter table tax_rates add column if not exists authority text;
alter table tax_rates add column if not exists exempt_reason text;
alter table tax_rates add column if not exists valid_from date;
alter table tax_rates add column if not exists valid_to date;
