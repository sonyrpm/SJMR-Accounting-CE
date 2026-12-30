-- Local username/password for fully offline sign-in (this computer only).
alter table staff_users add column if not exists password_hash text;
