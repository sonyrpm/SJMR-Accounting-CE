alter table whatsapp_settings add column if not exists tpl_internal_copy text not null default '';
alter table whatsapp_settings add column if not exists internal_pdf_only boolean not null default false;
alter table settings add column if not exists wa_btn_send_me boolean not null default false;
alter table settings add column if not exists dashboard_default_layout text not null default '';
alter table settings add column if not exists dashboard_super_layout text not null default '';
alter table settings add column if not exists dashboard_migrated boolean not null default false;
alter table staff_users add column if not exists dashboard_layout text not null default '';
