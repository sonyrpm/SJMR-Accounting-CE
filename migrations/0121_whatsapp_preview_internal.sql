-- Fix 464: own switch for "Resend internal copy" in Print preview (before, "WhatsApp in Print preview" turned on both buttons).
-- A company that had the old switch on keeps both buttons.
alter table whatsapp_settings add column if not exists preview_internal boolean not null default false;
update whatsapp_settings set preview_internal = preview_send where preview_send = true and preview_internal = false;
