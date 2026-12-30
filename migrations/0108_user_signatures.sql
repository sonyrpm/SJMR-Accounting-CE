-- Fix 337: each user can have their own signature (company switch, default off). The picture is a file in the company
-- Pictures folder on the main PC; the books keep only its file name. document_creators remembers who created a document
-- (internal only, no field on any screen) so a printed document can carry its creator's signature.
alter table settings add column if not exists user_signatures boolean not null default false;
alter table staff_users add column if not exists signature_file text;
alter table staff_users add column if not exists signature_size_pt integer;
alter table staff_users add column if not exists signature_offset_pt integer;
alter table staff_users add column if not exists signature_offset_y_pt integer;
create table if not exists document_creators (
  doc_type text not null,
  doc_id text not null,
  user_id text not null,
  created_at timestamptz not null default now(),
  primary key (doc_type, doc_id)
);
