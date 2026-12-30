-- Fix 467: tax invoice lines may be typed text without an item (default on = old behaviour).
-- While UAE e-invoicing is on, typed lines are refused whatever this says.
alter table settings add column if not exists allow_typed_lines boolean not null default true;
