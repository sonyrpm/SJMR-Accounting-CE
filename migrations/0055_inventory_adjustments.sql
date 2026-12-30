-- Inventory adjustments. Additive. Existing stock and journals are not rewritten.

alter table settings add column if not exists adj_prefix text not null default 'ADJ-';
alter table settings add column if not exists next_adj_no integer not null default 1;
alter table settings add column if not exists adj_defaults text not null default '{}';

create table if not exists inventory_adjustments (
  id text primary key,
  reference_no text not null,
  adjust_date date not null,
  mode text not null,
  purpose text not null,
  qty_entry text not null default 'ISSUE',
  account_code text not null,
  customer_id text not null default '',
  job_id text not null default '',
  memo text not null default '',
  tax_decision text not null default '',
  tax_note text not null default '',
  tax_ref text not null default '',
  status text not null default 'POSTED',
  client_request_id text not null default '',
  voucher_id text not null default '',
  created_by text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create unique index if not exists inventory_adjustments_ref_uidx on inventory_adjustments (reference_no);
create unique index if not exists inventory_adjustments_req_uidx on inventory_adjustments (client_request_id) where client_request_id <> '';

create table if not exists inventory_adjustment_lines (
  id text primary key,
  adjustment_id text not null,
  item_id text not null,
  line_no integer not null default 0,
  entered_unit text not null default '',
  factor double precision not null default 1,
  entered_qty double precision not null default 0,
  base_delta double precision not null default 0,
  before_qty double precision not null default 0,
  after_qty double precision not null default 0,
  before_value double precision not null default 0,
  after_value double precision not null default 0,
  qty_cost double precision not null default 0,
  value_residual double precision not null default 0,
  unit_cost_entered double precision not null default 0,
  account_code text not null default '',
  line_memo text not null default '',
  job_id text not null default ''
);
create index if not exists inventory_adjustment_lines_doc_idx on inventory_adjustment_lines (adjustment_id);

create table if not exists stock_value_events (
  id text primary key,
  item_id text not null,
  adjustment_id text not null,
  line_id text not null,
  event_date text not null,
  amount double precision not null,
  before_value double precision not null,
  after_value double precision not null,
  method text not null default '',
  created_at timestamptz default now()
);
create index if not exists stock_value_events_item_idx on stock_value_events (item_id, event_date);
create index if not exists stock_value_events_doc_idx on stock_value_events (adjustment_id);
