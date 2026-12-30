alter table quotations add column if not exists ro_data jsonb;
alter table settings add column if not exists ro_settings jsonb;
alter table settings add column if not exists ro_next_number bigint;
alter table settings add column if not exists ro_number_year text;
alter table settings add column if not exists ro_picture_folder text;
