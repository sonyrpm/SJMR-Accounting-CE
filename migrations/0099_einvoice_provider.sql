-- Fix 271: UAE e-invoicing. The last known state of a tax invoice or credit note at the e-invoicing provider (sent through the
-- connector, Settings > Tax & Sales > E-invoicing): which provider, Sandbox or Live, the provider's entry id, its status and tax
-- authority status, a short message and when it was read. The provider key is NOT here (it stays on the main PC, never in the books).
alter table invoices add column if not exists einvoice_provider text;
alter table invoices add column if not exists einvoice_env text;
alter table invoices add column if not exists einvoice_entry_id text;
alter table invoices add column if not exists einvoice_status text;
alter table invoices add column if not exists einvoice_tax_status text;
alter table invoices add column if not exists einvoice_status_at timestamptz;
alter table invoices add column if not exists einvoice_message text;
alter table credit_notes add column if not exists einvoice_provider text;
alter table credit_notes add column if not exists einvoice_env text;
alter table credit_notes add column if not exists einvoice_entry_id text;
alter table credit_notes add column if not exists einvoice_status text;
alter table credit_notes add column if not exists einvoice_tax_status text;
alter table credit_notes add column if not exists einvoice_status_at timestamptz;
alter table credit_notes add column if not exists einvoice_message text;
