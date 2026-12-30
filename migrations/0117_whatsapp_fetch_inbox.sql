-- Fix 415: the company can list incoming WhatsApp text. PDF and image files are not stored.
alter table whatsapp_settings add column if not exists fetch_inbox boolean not null default false;
