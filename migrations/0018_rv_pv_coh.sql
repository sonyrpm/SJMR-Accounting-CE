-- RV/PV Auto/Manual numbering, Cash duplicate exception, COH export marker.
-- Additive only. Existing receipts, payments, journals and balances are not rewritten.

alter table settings add column if not exists receipt_prefix text not null default 'RV-';
alter table settings add column if not exists receipt_numbering text not null default 'auto';
alter table settings add column if not exists vendor_payment_numbering text not null default 'auto';

alter table receipts add column if not exists coh_exported_at timestamptz;
alter table vendor_payments add column if not exists coh_exported_at timestamptz;

alter table receipts drop constraint if exists receipts_receipt_no_key;
drop index if exists receipts_receipt_no_key;
drop index if exists receipts_receipt_no_uidx;
create unique index if not exists receipts_receipt_no_noncash_uidx
  on receipts (receipt_no) where lower(btrim(receipt_no)) <> 'cash';

alter table vendor_payments drop constraint if exists vendor_payments_payment_no_key;
alter table vendor_payments drop constraint if exists vendor_payments_no_key;
drop index if exists vendor_payments_payment_no_key;
drop index if exists vendor_payments_no_key;
drop index if exists vendor_payments_no_uidx;
create unique index if not exists vendor_payments_no_noncash_uidx
  on vendor_payments (payment_no) where lower(btrim(payment_no)) <> 'cash';
