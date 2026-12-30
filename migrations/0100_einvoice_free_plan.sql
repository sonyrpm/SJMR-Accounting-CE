-- Fix 275: UAE e-invoicing. "My provider plan has no API (for example Aigentrix Free)": on by default. While on, the invoice and credit
-- note pages show only the e-invoice file (XML) to upload at the provider; the API buttons (Check / Send / Refresh) are hidden and refused.
alter table settings add column if not exists einvoice_free_plan boolean not null default true;
