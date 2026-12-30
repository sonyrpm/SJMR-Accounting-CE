create table if not exists keyboard_shortcuts (
  user_id text not null,
  action_key text not null,
  combo text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, action_key)
);
