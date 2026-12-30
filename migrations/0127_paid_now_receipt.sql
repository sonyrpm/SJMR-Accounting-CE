alter table invoices add column if not exists paid_now_receipt_id text;
create index if not exists receipts_invoice_idx on receipts (invoice_id);
create index if not exists vendor_payments_purchase_idx on vendor_payments (purchase_id);
