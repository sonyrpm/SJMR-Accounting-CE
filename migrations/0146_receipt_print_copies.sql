-- Fix 769: the number of receipt copies the print preview starts with (1 to 4). Display / print only.
alter table settings add column if not exists receipt_print_copies integer not null default 1;
