-- WhatsApp is a communication layer only. These tables never post journals.

create table if not exists whatsapp_settings (
  id text primary key,
  my_number text not null default '',
  resend_on_edit boolean not null default false,
  auto_invoice boolean not null default false,
  auto_receipt boolean not null default false,
  auto_credit_note boolean not null default false,
  auto_quotation boolean not null default false,
  copy_invoice boolean not null default false,
  copy_receipt boolean not null default false,
  copy_credit_note boolean not null default false,
  copy_quotation boolean not null default false,
  copy_purchase boolean not null default false,
  copy_payment boolean not null default false,
  tpl_invoice text not null default '',
  tpl_receipt text not null default '',
  tpl_credit_note text not null default '',
  tpl_quotation text not null default '',
  tpl_internal_invoice text not null default '',
  tpl_internal_receipt text not null default '',
  tpl_internal_credit_note text not null default '',
  updated_at timestamptz not null default now()
);

insert into whatsapp_settings (id) values ('install') on conflict (id) do nothing;

alter table customers add column if not exists whatsapp_number text not null default '';
alter table customers add column if not exists whatsapp_enabled boolean not null default false;
alter table customers add column if not exists whatsapp_auto boolean not null default false;

create table if not exists whatsapp_messages (
  id text primary key,
  company_name text not null default '',
  doc_type text not null default '',
  doc_id text not null default '',
  doc_no text not null default '',
  customer_id text not null default '',
  customer_name text not null default '',
  recipient_type text not null default 'customer',
  recipient_number text not null default '',
  message_body text not null default '',
  pdf_path text not null default '',
  status text not null default 'pending',
  attempt_count integer not null default 0,
  error_message text not null default '',
  event_key text not null default 'posted',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  last_attempt_at timestamptz
);

create index if not exists whatsapp_messages_doc on whatsapp_messages (doc_type, doc_id, recipient_type, event_key, status);
create index if not exists whatsapp_messages_customer on whatsapp_messages (customer_id, created_at);
