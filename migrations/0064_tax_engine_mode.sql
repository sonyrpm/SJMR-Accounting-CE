-- Fix 70 (tax engine S6): which tax calculation a company uses. legacy = the program's own rules (default),
-- shadow = legacy decides and the engine is compared and differences are logged, engine = the engine decides.
alter table settings add column if not exists tax_engine_mode text not null default 'legacy';
