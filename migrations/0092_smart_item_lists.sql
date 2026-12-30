-- Fix 217: smart item lists. On a sales or purchase form, clicking an item box without typing lists only the items this
-- customer already bought (or this vendor already sold us). A company switch in Settings > Inventory, on for every company.
alter table settings add column if not exists smart_item_lists boolean not null default true;
