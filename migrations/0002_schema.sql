-- Company books (shared, not per-user rows).
-- Money is double precision (never numeric/decimal) per product owner.

create table if not exists staff_users (
  id text primary key,
  user_id text not null unique,
  username text,
  name text not null,
  email text,
  role text not null default 'VIEWER',
  permissions text not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists staff_users_user_id_idx on staff_users (user_id);

create table if not exists settings (
  id text primary key default 'company',
  company_name text not null default 'Company',
  company_name_ar text not null default '',
  address text not null default '',
  phone text not null default '',
  email text not null default '',
  vat_trn text not null default '',
  invoice_prefix text not null default '2026/',
  proforma_prefix text not null default 'PRO/',
  credit_note_prefix text not null default 'CN/',
  purchase_prefix text not null default 'PUR/',
  purchase_order_prefix text not null default 'PO/',
  vendor_payment_prefix text not null default 'PV/',
  next_invoice_no integer not null default 1,
  next_proforma_no integer not null default 1,
  next_receipt_no integer not null default 1,
  next_credit_note_no integer not null default 1,
  next_voucher_no integer not null default 1,
  next_purchase_no integer not null default 1,
  next_purchase_order_no integer not null default 1,
  next_vendor_payment_no integer not null default 1,
  next_delivery_no integer not null default 1,
  vat_rate double precision not null default 5.0,
  logo_url text,
  stamp_url text,
  signature_url text,
  bank_details text,
  cash_accounts text not null default '',
  currency text not null default 'AED',
  currency_symbol text not null default 'AED',
  ui_font_size integer not null default 14,
  invoice_design text not null default 'classic',
  invoice_title_en text not null default 'TAX INVOICE',
  invoice_title_ar text not null default 'فاتورة ضريبية',
  show_prev_balance boolean not null default true,
  show_stamp_on_pdf boolean not null default true,
  software_name text not null default 'SJMR Accounting',
  software_logo_url text,
  updated_at timestamptz not null default now()
);

create table if not exists customers (
  id text primary key,
  customer_code text not null unique,
  name text not null,
  name_ar text,
  phone1 text,
  phone2 text,
  fax text,
  email text,
  address text,
  trn text,
  balance double precision not null default 0,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customers_name_idx on customers (name);

create table if not exists items (
  id text primary key,
  code text unique,
  name text not null,
  name_ar text,
  description text,
  sales_description text,
  purchase_description text,
  unit_price double precision not null default 0,
  cost_price double precision not null default 0,
  unit text not null default 'NOS',
  stock_qty double precision not null default 0,
  min_stock double precision not null default 0,
  is_active boolean not null default true,
  is_service boolean not null default false,
  item_type text not null default 'BOTH',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists invoices (
  id text primary key,
  invoice_no text not null unique,
  invoice_date date not null default current_date,
  customer_id text not null references customers(id),
  do_no text,
  do_date date,
  terms text not null default 'AS AGREED',
  sales_person text,
  subtotal double precision not null default 0,
  discount double precision not null default 0,
  vat_amount double precision not null default 0,
  total_amount double precision not null default 0,
  paid_amount double precision not null default 0,
  balance double precision not null default 0,
  status text not null default 'DRAFT',
  notes text,
  payment_terms text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists invoices_customer_idx on invoices (customer_id);
create index if not exists invoices_date_idx on invoices (invoice_date);

create table if not exists invoice_items (
  id text primary key,
  invoice_id text not null references invoices(id) on delete cascade,
  item_id text references items(id),
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  sort_order integer not null default 0
);
create index if not exists invoice_items_invoice_idx on invoice_items (invoice_id);

create table if not exists proformas (
  id text primary key,
  proforma_no text not null unique,
  proforma_date date not null default current_date,
  customer_id text not null references customers(id),
  terms text not null default 'AS AGREED',
  sales_person text,
  subtotal double precision not null default 0,
  discount double precision not null default 0,
  vat_amount double precision not null default 0,
  total_amount double precision not null default 0,
  paid_amount double precision not null default 0,
  balance double precision not null default 0,
  status text not null default 'DRAFT',
  notes text,
  converted_to_invoice_id text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists proforma_items (
  id text primary key,
  proforma_id text not null references proformas(id) on delete cascade,
  item_id text references items(id),
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  sort_order integer not null default 0
);

create table if not exists receipts (
  id text primary key,
  receipt_no text not null unique,
  receipt_date date not null default current_date,
  customer_id text not null references customers(id),
  invoice_id text references invoices(id),
  proforma_id text references proformas(id),
  amount double precision not null default 0,
  discount_amount double precision not null default 0,
  payment_method text not null default 'CASH',
  cash_account text,
  cheque_no text,
  cheque_date date,
  bank_name text,
  notes text,
  prev_balance double precision not null default 0,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists receipts_customer_idx on receipts (customer_id);

create table if not exists credit_notes (
  id text primary key,
  credit_note_no text not null unique,
  credit_date date not null default current_date,
  customer_id text not null references customers(id),
  invoice_id text references invoices(id),
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  reason text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists delivery_notes (
  id text primary key,
  do_no text not null unique,
  do_date date not null default current_date,
  customer_id text not null references customers(id),
  invoice_id text references invoices(id),
  proforma_no text,
  notes text,
  status text not null default 'DELIVERED',
  created_at timestamptz not null default now()
);

create table if not exists delivery_note_items (
  id text primary key,
  delivery_note_id text not null references delivery_notes(id) on delete cascade,
  description text not null,
  quantity double precision not null default 0,
  serial_no text,
  sort_order integer not null default 0
);

create table if not exists accounts (
  id text primary key,
  code text not null unique,
  name text not null,
  name_ar text,
  type text not null,
  parent_id text,
  is_active boolean not null default true,
  is_system boolean not null default false,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists accounts_type_idx on accounts (type);

create table if not exists vouchers (
  id text primary key,
  entry_no integer not null,
  voucher_date date not null default current_date,
  voucher_type text not null default 'JOURNAL',
  ref_no text,
  narration text,
  source_type text,
  source_id text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists vouchers_date_idx on vouchers (voucher_date);
create index if not exists vouchers_source_idx on vouchers (source_type, source_id);

create table if not exists voucher_lines (
  id text primary key,
  voucher_id text not null references vouchers(id) on delete cascade,
  account_id text references accounts(id),
  account_code text not null,
  account_name text not null,
  debit double precision not null default 0,
  credit double precision not null default 0,
  narration text
);
create index if not exists voucher_lines_voucher_idx on voucher_lines (voucher_id);
create index if not exists voucher_lines_code_idx on voucher_lines (account_code);

create table if not exists stock_movements (
  id text primary key,
  item_id text not null references items(id),
  type text not null,
  quantity double precision not null default 0,
  reference text,
  remarks text,
  move_date date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists audit_logs (
  id text primary key,
  user_id text,
  user_name text,
  action text not null,
  entity_type text not null,
  entity_id text,
  entity_no text,
  customer_id text,
  customer_name text,
  amount double precision,
  old_data text,
  new_data text,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on audit_logs (created_at desc);

create table if not exists suppliers (
  id text primary key,
  supplier_code text not null unique,
  name text not null,
  phone text,
  email text,
  address text,
  trn text,
  balance double precision not null default 0,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists purchase_orders (
  id text primary key,
  po_no text not null unique,
  po_date date not null default current_date,
  supplier_id text not null references suppliers(id),
  expected_date date,
  subtotal double precision not null default 0,
  discount double precision not null default 0,
  vat_amount double precision not null default 0,
  total_amount double precision not null default 0,
  status text not null default 'DRAFT',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists purchase_order_items (
  id text primary key,
  po_id text not null references purchase_orders(id) on delete cascade,
  item_id text references items(id),
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  received_qty double precision not null default 0,
  sort_order integer not null default 0
);

create table if not exists purchases (
  id text primary key,
  purchase_no text not null unique,
  purchase_date date not null default current_date,
  supplier_id text not null references suppliers(id),
  supplier_inv_no text,
  purchase_order_id text,
  subtotal double precision not null default 0,
  discount double precision not null default 0,
  vat_amount double precision not null default 0,
  total_amount double precision not null default 0,
  paid_amount double precision not null default 0,
  balance double precision not null default 0,
  status text not null default 'ISSUED',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists purchase_items (
  id text primary key,
  purchase_id text not null references purchases(id) on delete cascade,
  item_id text references items(id),
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  sort_order integer not null default 0
);

create table if not exists vendor_payments (
  id text primary key,
  payment_no text not null unique,
  payment_date date not null default current_date,
  supplier_id text not null references suppliers(id),
  purchase_id text references purchases(id),
  amount double precision not null default 0,
  discount_amount double precision not null default 0,
  payment_method text not null default 'CASH',
  cash_account text,
  cheque_no text,
  bank_name text,
  notes text,
  created_by text,
  created_at timestamptz not null default now()
);
