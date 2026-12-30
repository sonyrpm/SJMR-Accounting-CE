-- Fix 80 (India GST P3 + P4): the company's own state and legal name, and the item tax code (HSN / SAC).
-- All columns are nullable and empty for every company that exists today: a UAE company never reads or writes them.
-- The state of a customer or supplier is its Place of Supply (places_of_supply, added by ensurePlaces).
alter table settings add column if not exists state_code text;
alter table settings add column if not exists legal_name text;
alter table items add column if not exists hsn_code text;
