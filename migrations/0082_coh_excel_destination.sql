-- Values-only COH export: existing companies keep the normal worksheet destination.
alter table settings add column if not exists coh_target_type text not null default 'worksheet';
alter table settings add column if not exists coh_cash_table text not null default '';
alter table settings add column if not exists coh_pdc_table text not null default '';
alter table settings add column if not exists coh_enabled boolean not null default true;
