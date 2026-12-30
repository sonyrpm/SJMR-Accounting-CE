-- Fix 487: VAT-inclusive rates keep the agreed price. A sales line with the incl. VAT tick stores the rate as typed, INCLUDING VAT
-- (unit_price_incl); its net and VAT are worked out from that gross (1 x 250.00 at 5% = 238.10 + 11.90 = 250.00). A discount typed
-- including VAT on a document whose lines are all inclusive is kept as typed (discount_incl); the discount column keeps its net part.
-- Nullable, additive: null = an ordinary line / discount. Saved documents are not changed.
alter table invoice_items add column if not exists unit_price_incl double precision;
alter table proforma_items add column if not exists unit_price_incl double precision;
alter table quotation_items add column if not exists unit_price_incl double precision;
alter table invoices add column if not exists discount_incl double precision;
alter table proformas add column if not exists discount_incl double precision;
alter table quotations add column if not exists discount_incl double precision;
