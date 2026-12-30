-- Fix 406: payment terms (days and label) and credit limit on customers / suppliers; a due date on invoices and bills.
-- All nullable / additive. Existing documents get a due date once: the document date plus the days written in the invoice's
-- terms text ("Net 30", "30 days", "30"), else the document date. Nothing else is changed.
alter table customers add column if not exists payment_terms_days integer;
alter table customers add column if not exists payment_terms_label text;
alter table customers add column if not exists credit_limit double precision;
alter table suppliers add column if not exists payment_terms_days integer;
alter table suppliers add column if not exists payment_terms_label text;
alter table suppliers add column if not exists credit_limit double precision;
alter table invoices add column if not exists due_date date;
alter table purchases add column if not exists due_date date;
update invoices set due_date = invoice_date + coalesce((
  select coalesce(
    substring(t.txt from '([0-9]{1,3})[[:space:]]*(?:days?|d)\y'),
    substring(t.txt from '^net[[:space:]]*([0-9]{1,3})$'),
    substring(t.txt from '^([0-9]{1,3})$')
  )::integer
  from (select lower(trim(coalesce(nullif(trim(invoices.payment_terms), ''), invoices.terms, ''))) as txt) t
), 0)
where due_date is null;
update purchases set due_date = purchase_date where due_date is null;
