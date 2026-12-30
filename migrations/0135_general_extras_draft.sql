-- Fix 647: the extra taxes a General document came to (JSON: name, accounts, base, amount), kept on the document.
-- Fix 649: a General company's tax setup being prepared (not active yet).
alter table invoices add column if not exists gen_extra_tax text;
alter table purchases add column if not exists gen_extra_tax text;
alter table proformas add column if not exists gen_extra_tax text;
alter table quotations add column if not exists gen_extra_tax text;
alter table settings add column if not exists general_tax_draft text;
