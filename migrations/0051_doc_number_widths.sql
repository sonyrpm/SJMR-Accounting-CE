-- Per-document minimum digit width. Null/missing/auto keeps the padding of the highest saved number.
-- Existing document numbers and counters are not rewritten.

alter table settings add column if not exists doc_number_widths text not null default '{}';
