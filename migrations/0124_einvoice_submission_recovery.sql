-- Fix 486: UAE e-invoicing (AZDAN). The exact outbound request is saved on the invoice / credit note BEFORE it is transmitted:
-- document number, the e-invoice XML, the Idempotency-Key (a retry key, NOT the API credential, which stays encrypted on the main
-- PC and never in the books) and the XML UUID. A send whose answer was lost is found again by that key, never by the number.
alter table invoices add column if not exists einvoice_request_no text;
alter table invoices add column if not exists einvoice_request_xml text;
alter table invoices add column if not exists einvoice_request_key text;
alter table invoices add column if not exists einvoice_request_uuid text;
alter table credit_notes add column if not exists einvoice_request_no text;
alter table credit_notes add column if not exists einvoice_request_xml text;
alter table credit_notes add column if not exists einvoice_request_key text;
alter table credit_notes add column if not exists einvoice_request_uuid text;
