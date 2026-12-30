-- New-row defaults only. Existing company values are not rewritten.

alter table settings alter column cash_accounts set default '';
alter table settings alter column vendor_payment_prefix set default 'PV-';
alter table settings alter column lan_enabled set default false;
alter table settings alter column pdc_alert_days drop not null;

alter table whatsapp_messages add column if not exists company_id text not null default 'company';
create index if not exists whatsapp_messages_company_status on whatsapp_messages (company_id, status);
