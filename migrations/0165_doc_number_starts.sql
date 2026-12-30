-- Fix 929: the first number of a document series, chosen in Settings > Numbers & prefixes.
-- JSON text: one entry per kind of document and printed prefix. Empty = the numbers go on as before.
alter table settings add column if not exists doc_number_starts text not null default '{}';
