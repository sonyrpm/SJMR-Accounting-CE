create table if not exists dashboard_preferences (id text primary key, value text not null default '{}', updated_at timestamptz not null default now());

create table if not exists dashboard_reminders (
    id text primary key, owner_id text not null, title text not null, note text not null default '',
    anchor_wall text not null, time_zone text not null, repeat_rule text not null default 'none', due_at timestamptz not null,
    done boolean not null default false, version integer not null default 1, deleted_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create index if not exists dashboard_reminders_due_idx on dashboard_reminders (owner_id, done, due_at);

create table if not exists dashboard_reminder_events (
    id text primary key, reminder_id text not null references dashboard_reminders(id), owner_id text not null,
    due_at timestamptz not null, completed_at timestamptz not null default now(), unique (reminder_id, due_at));

create table if not exists dashboard_alert_receipts (id text primary key, owner_id text not null, received_at timestamptz not null default now());

create table if not exists dashboard_vat_submissions (
    period_key text primary key, from_date date not null, to_date date not null, submitted_at timestamptz not null,
    submitted_by text not null, reference text not null default '', net_amount double precision not null, revoked_at timestamptz);
