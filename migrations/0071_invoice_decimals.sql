-- Fix 115: decimal places printed on invoices. Nullable: every existing company reads it as empty, which means
-- "the books' own decimals" (2 for UAE and India), so nothing changes until the owner chooses a number in Settings.
alter table settings add column if not exists invoice_decimals integer;
