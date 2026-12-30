-- Manual JV cheque fields and JV-originated PDC tracking.
-- Additive only. Does not post, reverse, or rewrite existing journals.

alter table voucher_lines add column if not exists cheque_no text;
alter table voucher_lines add column if not exists cheque_date date;

alter table receipts alter column customer_id drop not null;
alter table vendor_payments alter column supplier_id drop not null;
