-- Cheque paper size unit (mm / in). Additive. Does not post or reverse journals.

alter table cheque_templates add column if not exists page_unit text not null default 'mm';
