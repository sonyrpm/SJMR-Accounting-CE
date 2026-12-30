-- Fix 786: one default WhatsApp number (for example the customer manager) for "Send PDF to WhatsApp" in Print preview.
-- Empty = the customer's own number is shown, as before.
alter table whatsapp_settings add column if not exists preview_default_number text not null default '';
-- Fix 786: "Send PDF without message text" also for customer messages (off by default, like the internal copy switch).
alter table whatsapp_settings add column if not exists customer_pdf_only boolean not null default false;
