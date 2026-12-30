alter table settings add column if not exists pdf_root_folder text not null default '';
alter table settings add column if not exists negative_stock_warn boolean not null default true;
alter table settings add column if not exists negative_stock_block boolean not null default false;
alter table settings add column if not exists invoice_table_header_color text not null default '';
alter table settings add column if not exists quotation_prefix text not null default 'QT-';
alter table settings add column if not exists next_quotation_no integer not null default 1;
alter table settings add column if not exists lan_enabled boolean not null default true;

alter table invoices add column if not exists proforma_id text;
alter table proformas add column if not exists quotation_id text;
alter table purchases add column if not exists purchase_order_id text;

create unique index if not exists invoices_proforma_id_uidx on invoices (proforma_id) where proforma_id is not null;
create unique index if not exists proformas_quotation_id_uidx on proformas (quotation_id) where quotation_id is not null;
create unique index if not exists purchases_po_id_uidx on purchases (purchase_order_id) where purchase_order_id is not null;
create unique index if not exists delivery_notes_invoice_id_uidx on delivery_notes (invoice_id) where invoice_id is not null;

create table if not exists quotations (
  id text primary key,
  quotation_no text not null unique,
  quotation_date date not null default current_date,
  valid_until date,
  customer_id text not null references customers(id),
  terms text not null default 'AS AGREED',
  sales_person text,
  subtotal double precision not null default 0,
  discount double precision not null default 0,
  vat_amount double precision not null default 0,
  total_amount double precision not null default 0,
  status text not null default 'DRAFT',
  notes text,
  converted_to_proforma_id text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quotation_items (
  id text primary key,
  quotation_id text not null references quotations(id) on delete cascade,
  item_id text references items(id),
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  sort_order integer not null default 0
);
