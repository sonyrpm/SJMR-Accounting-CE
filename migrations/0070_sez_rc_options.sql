-- Fix 102: two Settings switches and one column. All nullable; every existing company reads both switches as off,
-- so nothing changes until the owner turns them on.
--  gst_sez_same_state : India - an SEZ supply with IGST is allowed inside the company's own state (IGST is charged).
--  rc_debit_pair      : UAE  - a debit note on a reverse-charge bill also reverses the input / output reverse-charge VAT pair.
--  debit_notes.rc_vat_amount : the reverse-charge VAT a debit note reversed (for the VAT 201 report); empty = none.
alter table settings add column if not exists gst_sez_same_state boolean;
alter table settings add column if not exists rc_debit_pair boolean;
alter table debit_notes add column if not exists rc_vat_amount double precision;
