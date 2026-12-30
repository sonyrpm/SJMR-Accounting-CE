-- Plan v3 section 7 (PSQL Phase 2b): one row per save request, written in the same transaction as the save.
-- A retry with the same request id returns the stored result instead of saving a second document.
-- Rows older than 30 days are pruned when the books are prepared. Company books data, included in backup/restore.
create table if not exists save_requests (
  request_id text primary key,
  session_id text not null default '',
  user_id text not null,
  kind text not null,
  doc_id text not null default '',
  state text not null default 'pending',
  atomic boolean not null default true,
  created_at timestamptz not null default now(),
  result jsonb
);
create index if not exists save_requests_created_idx on save_requests (created_at);
