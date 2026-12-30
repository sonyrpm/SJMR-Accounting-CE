-- Fix 414: Send copy to my WhatsApp can include a proforma. Off until the company turns it on.
alter table whatsapp_settings add column if not exists copy_proforma boolean not null default false;
