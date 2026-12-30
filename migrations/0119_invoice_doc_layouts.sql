-- Fix 441: a separate invoice design per document type (switch + layout per type, JSON). Text, additive.
alter table settings add column if not exists invoice_doc_layouts text not null default '';
