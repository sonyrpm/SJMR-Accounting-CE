-- Manual Journal (JV) document numbering. Additive only.
-- Does not rewrite existing entry_no (global journal sequence) or posted amounts.

alter table settings add column if not exists jv_prefix text not null default 'JV-';
alter table settings add column if not exists next_jv_no integer not null default 1;

alter table vouchers add column if not exists jv_no text;

create unique index if not exists vouchers_jv_no_live_uidx
  on vouchers (jv_no)
  where coalesce(jv_no, '') <> ''
    and coalesce(reversal_of, '') = ''
    and coalesce(reversed_by, '') = '';
