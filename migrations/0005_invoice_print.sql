-- Extra print options: top margin, company type size, logo/header flags (JSON).
alter table settings add column if not exists invoice_top_mm integer not null default 0;
alter table settings add column if not exists invoice_company_size text not null default 'medium';
alter table settings add column if not exists invoice_print_opts text not null default '{}';
