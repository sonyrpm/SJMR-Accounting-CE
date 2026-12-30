alter table voucher_lines add column if not exists party_type text;
alter table voucher_lines add column if not exists party_id text;
alter table voucher_lines add column if not exists party_name text;

alter table settings add column if not exists invoice_title_size text not null default 'large';
alter table settings add column if not exists invoice_pdf_folder text not null default '';
alter table settings add column if not exists software_logo_url text;
alter table settings add column if not exists software_icon_url text;

create index if not exists voucher_lines_party_idx on voucher_lines (party_type, party_id);
