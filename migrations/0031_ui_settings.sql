alter table settings add column if not exists ui_new_window_browser boolean not null default true;
alter table settings add column if not exists ui_new_window_electron boolean not null default true;
alter table settings add column if not exists ui_scroll_browser boolean not null default false;
alter table settings add column if not exists ui_scroll_electron boolean not null default false;
alter table settings add column if not exists ui_save_delay_sec integer not null default 10;
