alter table whatsapp_settings add column if not exists tpl_pdf_filename text;
alter table whatsapp_messages add column if not exists pdf_filename text;
