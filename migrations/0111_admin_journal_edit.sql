-- Developer-controlled Admin correction access for manual and tax journals.
alter table settings add column if not exists admin_journal_edit_enabled boolean default true;
