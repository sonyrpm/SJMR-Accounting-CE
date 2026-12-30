-- Fix 436: Invoice Design tools switches (all off by default) and the company's saved designs (presets). Text, additive.
alter table settings add column if not exists invoice_design_tools text not null default '';
alter table settings add column if not exists invoice_design_presets text not null default '';
