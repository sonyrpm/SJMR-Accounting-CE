-- Fix 766: a receipt can print as a "simple receipt" (one amount, Total settlement, no discount line). The tick is saved with the
-- receipt and remembered on the customer as the start choice of the customer's next receipt.
alter table receipts add column if not exists simple_receipt boolean not null default false;
alter table customers add column if not exists simple_receipt boolean not null default false;
