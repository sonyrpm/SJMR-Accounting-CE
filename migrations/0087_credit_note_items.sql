-- Credit note lines, same idea as invoice_items: the item, quantity and amounts that were credited.
create table if not exists credit_note_items (
  id text primary key,
  credit_note_id text not null references credit_notes(id) on delete cascade,
  invoice_item_id text,
  item_id text,
  description text not null,
  extra_desc text,
  quantity double precision not null default 0,
  unit_price double precision not null default 0,
  amount double precision not null default 0,
  vat_amount double precision not null default 0,
  sort_order integer not null default 0
);
create index if not exists credit_note_items_note_idx on credit_note_items (credit_note_id);
