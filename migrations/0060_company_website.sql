-- Company website for the New CW invoice layout (printed only when Show Website is on).
alter table settings add column if not exists website text not null default '';
