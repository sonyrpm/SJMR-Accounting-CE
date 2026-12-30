-- Fix 630: the official credit note reason code (BTAE-03: DL8.61.1.A-E or VD) chosen for the e-credit note; empty = guessed from the reason text.
alter table credit_notes add column if not exists einvoice_reason_code text;
