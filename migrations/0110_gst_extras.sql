-- Fix 357: India GST extras. Three company settings (defaulted) and a feature table for the extra fields of a document.
--  gst_einvoice_applicable : the company reports invoices to the e-invoice portal (shows the 30-day warning).
--  gst_hsn_min_digits      : minimum digits of an item's HSN / SAC code (0 = the old rule, 4 / 6 / 8 accepted).
--  gst_doc_extras          : show Ship-to, transport, e-way bill and IRN fields on tax invoices (default on).
alter table settings add column if not exists gst_einvoice_applicable boolean not null default false;
alter table settings add column if not exists gst_hsn_min_digits integer not null default 0;
alter table settings add column if not exists gst_doc_extras boolean not null default true;
create table if not exists gst_doc_extra (
  doc_type text not null,
  doc_id text not null,
  data text not null default '{}',
  updated_at timestamptz default now(),
  primary key (doc_type, doc_id)
);
