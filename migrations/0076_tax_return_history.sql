alter table tax_return_settlements add column if not exists voided_at timestamptz;
alter table tax_return_settlements add column if not exists filed_net double precision;
alter table tax_return_settlements add column if not exists record_origin text not null default 'POSTED';
alter table tax_return_settlements add column if not exists request_key text;
alter table tax_return_settlements add column if not exists revision integer not null default 1;
alter table tax_return_payments add column if not exists voided_at timestamptz;
alter table tax_return_payments add column if not exists record_origin text not null default 'POSTED';
alter table tax_return_payments add column if not exists request_key text;
alter table tax_return_payments add column if not exists revision integer not null default 1;
create table if not exists tax_return_adjustments (
 id text primary key, settlement_id text not null references tax_return_settlements(id),
 kind text not null, amount double precision not null, account_code text not null,
 authority_code text not null, posting_date date not null, reference text not null,
 reason text not null, journal_id text not null unique references vouchers(id),
 voided_at timestamptz, revision integer not null default 1,
 created_by text not null, created_at timestamptz not null default now()
);
