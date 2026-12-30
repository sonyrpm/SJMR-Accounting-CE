-- Fix 855: two company switches of the sales forms: the customer's balance row, and stock + last price under each line. On by default.
alter table settings add column if not exists sale_customer_row boolean not null default true;
alter table settings add column if not exists sale_line_facts boolean not null default true;
