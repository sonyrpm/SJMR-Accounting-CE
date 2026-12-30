-- Fix 629: UAE e-invoicing scope and archive (MoF guidelines V2.1, sections 5.4, 6.1-6.2, 18.3).
-- customers.buyer_type: 'business' (e-invoiced, also without a TRN), 'consumer' (a person not in business: not e-invoiced),
-- empty = as before (a TRN means business, no TRN means consumer).
alter table customers add column if not exists buyer_type text;
-- The exemption reason code (DL8.46.1-4) written on exempt e-invoices (category E, type 480).
alter table settings add column if not exists einvoice_exempt_reason text;
-- The exact e-invoice XML given to the provider (or marked as sent), kept for the 5-year record (MD 243 Art. 11).
alter table invoices add column if not exists einvoice_archive_xml text;
alter table invoices add column if not exists einvoice_archived_at timestamptz;
alter table credit_notes add column if not exists einvoice_archive_xml text;
alter table credit_notes add column if not exists einvoice_archived_at timestamptz;
