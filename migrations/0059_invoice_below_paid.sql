-- Invoice edited below the amount already received or credited.
-- BLOCK (default): the edit is refused. CREDIT: the extra amount stays as customer credit.
-- excess_credit is null on older invoices; existing totals and balances are not rewritten.
alter table settings add column if not exists invoice_below_paid text not null default 'BLOCK';
alter table invoices add column if not exists excess_credit double precision;
