-- Fix 278: UAE e-invoicing. "Lock the document automatically when the provider approves it" (default on). When Refresh status (or the
-- automatic status check after a send) reads Delivered / Acknowledged, the invoice or credit note gets the sent mark (no edit, no delete).
alter table settings add column if not exists einvoice_auto_lock boolean not null default true;
