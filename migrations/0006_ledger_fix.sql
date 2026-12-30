alter table invoices add column if not exists payment_method text not null default 'CREDIT';
alter table invoices add column if not exists vat_kind text not null default 'STANDARD';
alter table invoices add column if not exists credit_amount double precision not null default 0;
alter table purchases add column if not exists payment_method text not null default 'CREDIT';
alter table purchases add column if not exists vat_kind text not null default 'STANDARD';
alter table purchases add column if not exists debit_amount double precision not null default 0;
alter table purchases add column if not exists charge_type text not null default 'STOCK';
alter table settings add column if not exists debit_note_prefix text not null default 'DN/';
alter table settings add column if not exists next_debit_note_no integer not null default 1;

create table if not exists debit_notes (
  id text primary key,
  debit_note_no text not null unique,
  debit_date date not null default current_date,
  supplier_id text not null references suppliers(id),
  purchase_id text references purchases(id),
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  reason text,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists debit_notes_supplier_idx on debit_notes (supplier_id);
