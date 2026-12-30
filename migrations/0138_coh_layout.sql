-- Fix 666: each company's own COH Excel layout (columns, description texts, custom text fields). Empty = the old fixed columns.
alter table settings add column if not exists coh_layout text not null default '';
