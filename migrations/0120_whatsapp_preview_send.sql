-- Fix 456: a PDF made from Print preview can be put into the WhatsApp Message center (not sent). Off by default.
alter table whatsapp_settings add column if not exists preview_send boolean not null default false;
