-- Fix 956 (General companies): customers who pay no tax (certificate number and its last day), the certificate text kept on the invoice,
-- and the extra taxes a credit / debit note took back.
alter table customers add column if not exists tax_free boolean not null default false;
alter table customers add column if not exists tax_free_cert text;
alter table customers add column if not exists tax_free_until date;
alter table invoices add column if not exists tax_free_note text;
alter table credit_notes add column if not exists gen_extra_tax text;
alter table debit_notes add column if not exists gen_extra_tax text;
