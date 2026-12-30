-- Fix 654: the input tax a reverse-charge return of a General company takes back (the bill's recovered share of this note's tax).
alter table debit_notes add column if not exists rc_recovered_amount double precision;
