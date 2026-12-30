create table if not exists tax_return_settlements (
  id text primary key, regime text not null, from_date date not null, to_date date not null,
  posting_date date not null, reference text not null, output_amount double precision not null,
  input_amount double precision not null, net_amount double precision not null,
  output_code text not null, input_code text not null, authority_code text not null,
  journal_id text unique references vouchers(id), snapshot text not null,
  created_by text not null, created_at timestamptz not null default now(),
  unique (regime, from_date, to_date), check (from_date <= to_date)
);
create table if not exists tax_return_payments (
  id text primary key, settlement_id text not null references tax_return_settlements(id),
  payment_date date not null, amount double precision not null check (amount > 0),
  account_code text not null, authority_code text not null, reference text not null,
  journal_id text not null unique references vouchers(id), created_by text not null,
  created_at timestamptz not null default now(), unique (authority_code, reference)
);
