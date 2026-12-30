-- Fix 122: smart customer / vendor name lists (recent bills first on new invoices and bills, owing parties first on
-- receipts and payments, balance beside every name). A company switch kept by the administrator, on for every company.
alter table settings add column if not exists smart_party_lists boolean not null default true;
