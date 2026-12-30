alter table vouchers add column if not exists status text;
alter table vouchers add column if not exists journal_kind text;
alter table vouchers add column if not exists version integer;
alter table vouchers add column if not exists replacement_of text;
alter table vouchers add column if not exists replaced_by text;
alter table vouchers add column if not exists reversal_reason text;
