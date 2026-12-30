-- Fix 98 (India GST): "Input credit not allowed" on a purchase bill (Section 17(5)).
-- Nullable and empty for every bill that exists today (read as false); a UAE company never reads or writes it.
alter table purchases add column if not exists itc_blocked boolean;
