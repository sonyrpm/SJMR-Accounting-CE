-- Fix 787: petty cash sheets (notes only until a month is posted as one journal)
create table if not exists petty_cash_people (
      id text primary key,
      name text not null,
      opening numeric(18,3) not null default 0,
      opening_date date,
      is_active boolean not null default true,
      sort_order integer not null default 0,
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists petty_cash_entries (
      id text primary key,
      person_id text not null,
      entry_date date not null,
      kind text not null,
      description text not null default '',
      calc text not null default '',
      amount numeric(18,3) not null default 0,
      lines text,
      from_account text not null default '',
      voucher_id text,
      coh_exported_at timestamptz,
      post_id text,
      created_by text,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    );
create table if not exists petty_cash_posts (
      id text primary key,
      month text not null,
      voucher_id text,
      jv_no text,
      cash_account text not null default '',
      total numeric(18,3) not null default 0,
      entries integer not null default 0,
      posted_by text,
      posted_by_name text,
      posted_at timestamptz default now(),
      undone_at timestamptz,
      undone_by text,
      undone_reason text
    );
create index if not exists petty_cash_entries_person_idx on petty_cash_entries (person_id, entry_date);
create index if not exists petty_cash_entries_post_idx on petty_cash_entries (post_id);
create index if not exists petty_cash_posts_month_idx on petty_cash_posts (month);
alter table settings add column if not exists petty_cash_account text not null default '';
