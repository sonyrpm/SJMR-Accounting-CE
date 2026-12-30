-- Expense entry posts through the existing journal authority; debit equals credit.
-- Expense ledgers are debited; selected cash/bank ledgers are credited.
-- Tax invoices keep the existing purchase workflow; no tax calculation changes.
-- Stock, party balances, prior vouchers and closed-period rules are unchanged.
-- Groups and retry references are company books data, included in backup/restore.
create table if not exists expense_entry_groups (
  id text primary key,
  name text not null,
  items text not null default '[]',
  remember_amounts boolean not null default false,
  updated_by text not null,
  updated_at timestamptz not null default now()
);
create unique index if not exists expense_entry_groups_name_idx on expense_entry_groups (lower(trim(name)));
create table if not exists expense_entry_requests (
  id text primary key,
  user_id text not null,
  fingerprint text not null,
  journal_id text not null references vouchers(id),
  created_at timestamptz not null default now()
);
