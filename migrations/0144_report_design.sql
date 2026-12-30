-- Fix 742: each company's own report design (page, look, header / footer, numbers, Excel, columns per report). Empty = the standard design.
alter table settings add column if not exists report_design text not null default '';
