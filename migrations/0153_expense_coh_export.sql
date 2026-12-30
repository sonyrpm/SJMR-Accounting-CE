-- Track a COH export separately for each cash or bank account on an expense voucher.
-- Existing expense vouchers start with no export markers.
-- Exports read the posted journal amounts and write only to the configured workbook.
-- Journals, tax, stock and party balances retain their existing posting rules.
-- Export markers are backed up with the existing expense entry request table.
alter table expense_entry_requests add column if not exists coh_exports jsonb;
