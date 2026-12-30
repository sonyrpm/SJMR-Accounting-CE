-- Fix 65 (tax engine S2): per-document tax detail rows. Informational in this step: no report or journal reads them.
-- Header rows have line_id null; line rows carry the line id. The same table is created by ensureFeatureTables for old books.
create table if not exists document_tax (
  id text primary key,
  doc_type text not null,
  doc_id text not null,
  line_id text,
  component text not null default '',
  direction text not null default 'OUTPUT',
  rate double precision,
  taxable double precision not null default 0,
  amount double precision not null default 0,
  kind text not null default '',
  recoverable boolean not null default true,
  jurisdiction text,
  rule_id text,
  pack_version text not null default '',
  created_at timestamptz default now()
);
create index if not exists document_tax_doc_idx on document_tax (doc_type, doc_id);
