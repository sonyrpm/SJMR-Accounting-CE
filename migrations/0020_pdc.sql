-- PDC tracking. Additive only.
-- Relabels receipt/payment Method CHEQUE → PDC. Does not touch vouchers or amounts.

alter table settings add column if not exists pdc_alert_days integer not null default 3;

alter table receipts add column if not exists pdc_status text not null default '';
alter table receipts add column if not exists pdc_status_at timestamptz;
alter table receipts add column if not exists pdc_status_jv_id text;

alter table vendor_payments add column if not exists pdc_status text not null default '';
alter table vendor_payments add column if not exists pdc_status_at timestamptz;
alter table vendor_payments add column if not exists pdc_status_jv_id text;

update receipts
  set payment_method = 'PDC'
  where upper(btrim(payment_method)) = 'CHEQUE';

update vendor_payments
  set payment_method = 'PDC'
  where upper(btrim(payment_method)) = 'CHEQUE';

update receipts
  set pdc_status = 'PENDING'
  where upper(btrim(payment_method)) in ('PDC', 'CHEQUE')
    and coalesce(pdc_status, '') = '';

update vendor_payments
  set pdc_status = 'PENDING'
  where upper(btrim(payment_method)) in ('PDC', 'CHEQUE')
    and coalesce(pdc_status, '') = '';
