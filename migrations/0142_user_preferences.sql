-- Fix 689: per-user preferences (UI and display choices). Only adds a table; a user with no row inherits the company value.
create table if not exists user_preferences (
  staff_id text primary key,
  prefs text not null default '{}',
  updated_at timestamptz not null default now()
);
