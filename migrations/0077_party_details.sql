-- Optional party master details; no new requirements or changes to existing records.
alter table customers add column if not exists party_details text;
alter table suppliers add column if not exists party_details text;
