alter table accounts add column if not exists pnl_group text;
alter table jobs add column if not exists income_account text;
alter table invoice_items add column if not exists income_account text;
alter table invoice_items add column if not exists income_source text;
update accounts set pnl_group = 'operating_revenue' where code = '10000' and coalesce(pnl_group, '') = '';
update accounts set pnl_group = 'contra_revenue' where code = '10001' and coalesce(pnl_group, '') = '';
