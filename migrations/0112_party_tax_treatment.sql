-- Fix 405: tax treatment of a customer / supplier (codes from the tax pack, e.g. vat_registered, non_gcc, dz_vat_registered).
-- Nullable: an existing party keeps today's behaviour (worked out from its tax number and country) until a treatment is chosen.
alter table customers add column if not exists tax_treatment text;
alter table suppliers add column if not exists tax_treatment text;
