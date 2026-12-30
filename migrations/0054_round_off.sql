-- Invoice and purchase round-off. Existing totals are not rewritten.

alter table invoices add column if not exists round_off_enabled boolean not null default false;
alter table invoices add column if not exists round_off_applied_by text not null default 'NONE';
alter table invoices add column if not exists round_off_method text not null default 'OFF';
alter table invoices add column if not exists round_off_increment double precision;
alter table invoices add column if not exists round_off_amount double precision not null default 0;
alter table invoices add column if not exists total_before_round_off double precision;
alter table invoices add column if not exists round_off_account_code text not null default '11046';

alter table purchases add column if not exists round_off_enabled boolean not null default false;
alter table purchases add column if not exists round_off_applied_by text not null default 'NONE';
alter table purchases add column if not exists round_off_method text not null default 'OFF';
alter table purchases add column if not exists round_off_increment double precision;
alter table purchases add column if not exists round_off_amount double precision not null default 0;
alter table purchases add column if not exists total_before_round_off double precision;
alter table purchases add column if not exists round_off_account_code text not null default '11046';

alter table credit_notes add column if not exists round_off_amount double precision not null default 0;
alter table debit_notes add column if not exists round_off_amount double precision not null default 0;

alter table settings add column if not exists round_off_policy text not null default '';
