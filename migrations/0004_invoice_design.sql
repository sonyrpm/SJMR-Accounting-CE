-- Invoice customization: layout, type size, accent colour, language.
alter table settings add column if not exists invoice_text_size text not null default 'medium';
alter table settings add column if not exists invoice_accent text not null default '#0e7c7b';
alter table settings add column if not exists invoice_lang text not null default 'both';
