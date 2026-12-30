-- Fix 829: history of each smart party import, so Settings › System Administration › Party import can show it and undo it.
-- created_ids: parties the import added. filled: the empty fields it filled ({id, columns, details}). journal_id: its one opening balance journal.
-- Undo reverses that journal with a reversing entry (history is never rewritten), deletes only unused added parties, and empties only filled values that are unchanged.
create table if not exists party_import_batches (
  id text primary key,
  side text not null,
  file_name text,
  counts jsonb,
  created_ids jsonb,
  filled jsonb,
  journal_id text,
  opening_date date,
  created_by text,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by text
);
