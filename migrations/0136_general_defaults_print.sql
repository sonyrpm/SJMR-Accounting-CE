-- Fix 650: default tax code of an item, a customer and a vendor (General companies); the reason a line's tax code was changed by hand.
alter table items add column if not exists default_tax_rate_id text;
alter table customers add column if not exists default_tax_rate_id text;
alter table suppliers add column if not exists default_tax_rate_id text;
alter table invoice_items add column if not exists tax_note text;
alter table purchase_items add column if not exists tax_note text;
alter table proforma_items add column if not exists tax_note text;
alter table quotation_items add column if not exists tax_note text;
-- Fix 651: the General print profile (JSON) and what an invoice / credit note was issued with (language, tax names, title) for reprints.
alter table settings add column if not exists general_print text;
alter table invoices add column if not exists issue_snapshot text;
alter table credit_notes add column if not exists issue_snapshot text;
