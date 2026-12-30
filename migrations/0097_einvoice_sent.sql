-- Fix 265: UAE e-invoicing. When a user marks a tax invoice or credit note as sent to the e-invoicing provider it is locked:
-- no edit and no delete, only a credit note corrects it. The three fields hold when, by whom and the file's unique id.
alter table invoices add column if not exists einvoice_sent_at timestamptz;
alter table invoices add column if not exists einvoice_sent_by text;
alter table invoices add column if not exists einvoice_uuid text;
alter table credit_notes add column if not exists einvoice_sent_at timestamptz;
alter table credit_notes add column if not exists einvoice_sent_by text;
alter table credit_notes add column if not exists einvoice_uuid text;
