-- 21 Sep 2026 pack: additive columns only. Never rewrite journals or balances.
-- Unique indexes stay in books-repair (try/catch) so duplicates cannot block these columns.

alter table receipts add column if not exists description text;
alter table vendor_payments add column if not exists description text;
alter table vendor_payments add column if not exists cheque_date date;

alter table items add column if not exists item_kind text not null default 'INVENTORY';
alter table items add column if not exists expense_account text;

alter table settings add column if not exists sales_discount_enable boolean not null default false;
alter table settings add column if not exists auto_download_pdf boolean not null default true;
alter table settings add column if not exists show_tally2_total_row boolean not null default false;
alter table settings add column if not exists coh_xlsx_path text not null default '';
alter table settings add column if not exists coh_cash_sheet text not null default 'Cash & Bank';
alter table settings add column if not exists coh_pdc_sheet text not null default 'PDC';
alter table settings add column if not exists backup_folder text not null default '';
alter table settings add column if not exists last_login_backup_date text not null default '';
alter table settings add column if not exists hide_delete_buttons boolean not null default false;
alter table settings add column if not exists show_import_export boolean not null default true;

create table if not exists developer_errors (
  id text primary key,
  created_at timestamptz not null default now(),
  source text,
  message text,
  detail text
);
