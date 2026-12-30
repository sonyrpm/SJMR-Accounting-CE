-- Fix 854: a quotation may be converted straight to a tax invoice. Each side keeps the other's id.
alter table quotations add column if not exists converted_to_invoice_id text;
alter table invoices add column if not exists quotation_id text;
