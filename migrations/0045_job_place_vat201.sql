alter table places_of_supply add column if not exists is_default boolean not null default false;
create unique index if not exists places_one_default_uidx on places_of_supply (is_default) where is_default = true;

create unique index if not exists job_billing_seq_uidx on job_billing (company_id, job_id, sequence_no);
create unique index if not exists job_billing_invoice_uidx on job_billing (company_id, invoice_id)
  where status = 'posted' and coalesce(credit_note_id, '') = '' and billing_percentage > 0;
create unique index if not exists job_billing_credit_uidx on job_billing (company_id, credit_note_id)
  where status = 'posted' and coalesce(credit_note_id, '') <> '';
