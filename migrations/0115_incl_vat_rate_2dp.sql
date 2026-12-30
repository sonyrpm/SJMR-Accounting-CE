-- Fix 411: per-company switch "Incl. VAT rate to 2 decimals". Nullable, additive: null = not set = On (rate = price incl. VAT
-- / (1 + VAT rate) rounded to 2 decimals, amount = rate x qty); false = the earlier 4-decimal rate. Saved documents keep their values.
alter table settings add column if not exists incl_vat_rate_2dp boolean;
