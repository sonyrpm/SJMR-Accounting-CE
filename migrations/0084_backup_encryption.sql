-- Impact: backup storage format and one company preference only.
-- Existing journals, balances, dates, tax and stock are unchanged.
-- New and upgraded companies default to encrypted backups.
-- Restore keeps older plain backups readable; safety archives are detected too.
-- Licence, company identity and restore permission checks remain in force.
alter table settings add column if not exists backup_encryption_enabled boolean not null default true;
