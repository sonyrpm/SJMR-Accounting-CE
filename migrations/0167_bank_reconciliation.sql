-- Fix 935: bank reconciliation (statement lines, ticks, finished months). Ticking never changes an entry of the books.
create table if not exists bank_recons (
      id text primary key,
      account_code text not null,
      end_date date not null,
      closing numeric(18,3) not null default 0,
      start_date date not null,
      start_balance numeric(18,3) not null default 0,
      status text not null default 'OPEN',
      report text,
      finished_by text,
      finished_at timestamptz,
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists bank_lines (
      id text primary key,
      account_code text not null,
      line_date date not null,
      descr text not null default '',
      cheque_no text not null default '',
      amount numeric(18,3) not null,
      balance numeric(18,3),
      group_id text not null default '',
      refused text not null default '',
      recon_id text,
      import_id text,
      sort_order integer not null default 0,
      created_at timestamptz default now()
    );
create table if not exists bank_ticks (
      id text primary key,
      account_code text not null,
      voucher_id text not null,
      line_id text not null,
      source_type text not null default '',
      source_id text not null default '',
      entry_date date not null,
      amount numeric(18,3) not null,
      group_id text not null default '',
      how text not null default '',
      recon_id text,
      created_by text,
      created_at timestamptz default now()
    );
create table if not exists bank_rules (
      id text primary key,
      account_code text not null,
      kind text not null,
      match_text text not null default '',
      value text not null default '{}',
      updated_at timestamptz default now()
    );
create unique index if not exists bank_recons_open_uidx on bank_recons (account_code) where status = 'OPEN';
create index if not exists bank_lines_account_idx on bank_lines (account_code, line_date);
create unique index if not exists bank_ticks_line_uidx on bank_ticks (line_id);
create index if not exists bank_ticks_voucher_idx on bank_ticks (voucher_id);
create unique index if not exists bank_rules_uidx on bank_rules (account_code, kind, match_text);
alter table settings add column if not exists bank_recon_on boolean not null default false;
alter table settings add column if not exists bank_auto_on boolean not null default true;
alter table settings add column if not exists bank_auto_days integer not null default 5;
alter table settings add column if not exists bank_protect_on boolean not null default true;
