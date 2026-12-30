-- Existing runtime-created fields/tables, available before first-login restore. No saved values change.
alter table settings add column if not exists hi_sec_pin text;
alter table settings add column if not exists stock_valuation_method text;
alter table settings add column if not exists ui_calc_enabled boolean not null default false;
alter table settings add column if not exists ui_calc_size text not null default 'medium';
alter table settings add column if not exists invoice_table_header_text text not null default '#f4fffe';
alter table settings add column if not exists cheque_layout_rev text not null default '';
create table if not exists cloud_backup_log (id text primary key, local_backup_id text not null, drive_file_id text not null default '', size_bytes double precision not null default 0, status text not null default '', uploaded_at timestamptz, retry_count integer not null default 0, error_message text not null default '');
