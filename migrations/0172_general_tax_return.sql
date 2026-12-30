-- Fix 958 (General companies): the tax return with the company's own boxes uses the tax return tables of migrations 0075 and 0076.
-- is_refund = the tax office paid money back (the amount itself stays above 0). The setup of the return is inside settings.general_tax.
alter table tax_return_payments add column if not exists is_refund boolean not null default false;
