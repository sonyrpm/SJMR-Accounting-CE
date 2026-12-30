-- Printer paper size for cheque print (leaf / A4). Additive. Does not post or reverse journals.

alter table cheque_templates add column if not exists printer_paper text not null default 'leaf';
