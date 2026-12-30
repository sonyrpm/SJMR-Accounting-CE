-- Fix 266: the company's IBAN for UAE e-invoices. The official rule IBR-192-AE says a payment means code of 30 (credit transfer)
-- needs the seller's payment account (IBT-084). Without an IBAN the file says "instrument not defined" (code 1) instead.
alter table settings add column if not exists einvoice_iban text;
