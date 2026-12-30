-- Existing and new companies default to no Admin exception. No financial data changes.
alter table settings add column if not exists admin_locked_edit_enabled boolean not null default false;
