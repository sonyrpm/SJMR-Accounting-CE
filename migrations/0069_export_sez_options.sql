-- Fix 100 (India GST): export / SEZ sales and the two India options in Settings.
-- All nullable and empty for every company that exists today: no invoice has a supply type (a normal domestic sale),
-- export / SEZ sales read as switched off, and "input credit not allowed" on purchase bills reads as switched on (as it was).
-- A UAE company never reads or writes them.
alter table invoices add column if not exists supply_type text;
alter table settings add column if not exists gst_export_enabled boolean;
alter table settings add column if not exists itc_blocked_enabled boolean;
