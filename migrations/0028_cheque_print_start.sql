-- Print start side: which physical edge of the cheque leaf leads into the printer.
-- amount = amount/signature side first (default). crossing = older crossing-side first.
alter table cheque_templates add column if not exists print_start_side text not null default 'amount';
update cheque_templates set print_start_side = 'amount' where coalesce(print_start_side, '') = '';
