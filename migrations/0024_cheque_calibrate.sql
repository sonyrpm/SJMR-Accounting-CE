-- Cheque leaf size, feed, tray, and amount-in-words wrap. Additive. Does not post or reverse journals.

alter table cheque_templates add column if not exists feed_orientation text not null default '';
alter table cheque_templates add column if not exists paper_source text not null default 'Manual Feed';
alter table cheque_templates add column if not exists words_wrap_mm numeric not null default 0;

update cheque_templates
   set feed_orientation = orientation
 where coalesce(feed_orientation, '') = '';
