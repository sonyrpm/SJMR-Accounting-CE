-- Cheque printing for PDC Payable. Output only. Does not post or reverse journals.

create table if not exists cheque_templates (
  id text primary key,
  name text not null,
  bank_account_code text not null default '',
  orientation text not null default 'landscape',
  page_width_mm numeric not null default 190,
  page_height_mm numeric not null default 85,
  shift_right_mm numeric not null default 0,
  shift_down_mm numeric not null default 0,
  width_extend_mm numeric not null default 0,
  fields_json text not null default '{}',
  payee_prefix text not null default '**',
  payee_suffix text not null default '**',
  payee_wrap boolean not null default false,
  amount_prefix text not null default '**',
  amount_suffix text not null default '**',
  amount_no_trailing_zeros boolean not null default false,
  words_prefix text not null default '**',
  words_suffix text not null default '**',
  words_caps boolean not null default false,
  crossing text not null default 'Cross A/C Payee + Or Bearer',
  words_style text not null default 'UK',
  date_format text not null default 'DD/MM/YYYY',
  payee_rtl boolean not null default false,
  font_family text not null default 'Noto Sans',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table accounts add column if not exists cheque_template_id text;
alter table vendor_payments add column if not exists cheque_printed_at timestamptz;
