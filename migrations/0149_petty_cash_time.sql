-- Fix 789: the time of day of a petty cash entry (HH:MM), so entries of one day keep the order they were recorded in.
alter table petty_cash_entries add column if not exists entry_time text not null default '';
