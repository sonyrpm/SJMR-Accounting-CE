-- Fix 61: custom style for the active invoice layout, added (custom) layouts, and which one is selected.
alter table settings add column if not exists invoice_custom_css text not null default '';
alter table settings add column if not exists invoice_custom_layouts text not null default '';
alter table settings add column if not exists invoice_custom_active text not null default '';
