-- CE Fix 16: the key made from the company's own backup password (never the password). Empty = no own password.
alter table settings add column if not exists backup_own_key text;
