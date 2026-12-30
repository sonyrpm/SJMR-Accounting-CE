-- Fix 262: UAE e-invoicing (PINT AE) has its own switch, off by default. The trade licence number and its type are two
-- of the fields the Ministry of Finance list requires on every e-invoice (seller legal registration identifier).
alter table settings add column if not exists einvoice_enabled boolean not null default false;
alter table settings add column if not exists trade_license_no text;
alter table settings add column if not exists trade_license_type text;
-- who issued it: the authority name for a trade licence (TL), the two letter country code for a passport (PAS)
alter table settings add column if not exists trade_license_authority text;
