-- Fix 639: General country (any country). The company's own tax setup (tax on or off, tax name, tax number label, country, default rate),
-- as JSON text. Empty for UAE and India companies.
alter table settings add column if not exists general_tax text;
