-- Fix 673: company default of the PAID stamp. NULL (every company that exists now) = the stamp keeps showing; a new company is created with false.
alter table settings add column if not exists paid_stamp_on boolean;
