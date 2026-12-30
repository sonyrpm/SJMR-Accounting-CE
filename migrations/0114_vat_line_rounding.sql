-- Fix 409: Developer switch "UAE item line VAT rounding" (Fix 408). Nullable, additive: null = not set = on (FTA per-line rule);
-- false = VAT per rate on the summed lines (Fix 403 / Zoho's rule). Saved documents keep their stored VAT either way.
alter table settings add column if not exists vat_line_rounding boolean;
