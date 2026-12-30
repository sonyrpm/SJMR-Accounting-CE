alter table settings add column if not exists allow_voucher_number_skip boolean default false;
alter table settings add column if not exists voucher_number_skips jsonb;
