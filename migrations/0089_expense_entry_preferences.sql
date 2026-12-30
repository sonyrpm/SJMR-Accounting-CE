-- Each user remembers an expense payment default inside the current company's books.
-- This preference posts no transaction and changes no balance or document number.
-- Expense and payment amounts still use the existing journal posting authority.
-- Tax, stock, closed periods and posted journal history are unchanged.
-- Backups include the preference; Clear Transactions keeps it with other masters.
create table if not exists expense_entry_preferences (
  user_id text primary key,
  cash_account text not null default '',
  updated_at timestamptz not null default now()
);
