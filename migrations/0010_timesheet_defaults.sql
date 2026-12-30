-- Additive timesheet defaults (office no-overtime). Never drop existing books.

alter table employees add column if not exists no_overtime boolean not null default false;
alter table employees alter column default_deduction_hours set default 1;
alter table employees alter column rest_to set default '15:00';
