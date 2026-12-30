-- Fix 55: one saved design profile per invoice layout (JSON).
alter table settings add column if not exists invoice_layout_profiles text not null default '';
