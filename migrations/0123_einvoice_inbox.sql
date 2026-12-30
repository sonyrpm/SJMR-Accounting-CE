-- Fix 468: supplier e-invoices received through the provider (AZDAN). Switch default off; the time of the newest fetched document.
alter table settings add column if not exists einvoice_receive boolean not null default false;
alter table settings add column if not exists einvoice_inbox_since text;
