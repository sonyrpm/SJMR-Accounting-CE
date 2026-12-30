-- Fix 338: "Add 'Against quotation ...' to the first line when a quotation is converted" (default off).
-- Before this the text was always added; now printed documents and e-invoice descriptions stay unchanged unless the owner turns it on.
alter table settings add column if not exists quotation_reference_on boolean not null default false;
