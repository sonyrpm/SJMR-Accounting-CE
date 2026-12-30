-- Amount-in-words wrap vs shrink, and line spacing. Additive. Does not post or reverse journals.

alter table cheque_templates add column if not exists words_fit text not null default 'wrap';
alter table cheque_templates add column if not exists words_line_height numeric not null default 1.25;
