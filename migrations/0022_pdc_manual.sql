-- Manual PDC (unposted draft until the opening Manual JV is posted).
-- Additive only. Does not post, reverse, or rewrite existing journals.

alter table receipts add column if not exists pdc_offset_code text not null default '';
alter table receipts add column if not exists pdc_open_jv_id text;

alter table vendor_payments add column if not exists pdc_offset_code text not null default '';
alter table vendor_payments add column if not exists pdc_open_jv_id text;
