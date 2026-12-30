create table if not exists year_end_config (
 id text primary key default 'company' check(id='company'), enabled boolean not null default false,
 start_month integer not null default 1 check(start_month between 1 and 12),
 start_day integer not null default 1 check(start_day between 1 and 31),
 first_date date, equity_code text not null default '', confirmed boolean not null default false);
insert into year_end_config(id) values('company') on conflict do nothing;
create table if not exists year_end_guard (id text primary key, revision bigint not null default 0);
insert into year_end_guard(id) values('company') on conflict do nothing;
create table if not exists year_end_periods (
 id text primary key, start_date date not null unique, end_date date not null,
 status text not null check(status in ('CLOSED','REOPENED')), revision integer not null,
 close_id text not null, check(start_date<=end_date));
create table if not exists year_end_runs (
 id text primary key, request_key text not null unique, start_date date not null, end_date date not null,
 revision integer not null, action text not null check(action in ('CLOSE','REOPEN')),
 journal_id text unique, linked_run_id text, equity_code text not null,
 backup_ref text not null, snapshot text not null, actor text not null, reason text not null default '',
 created_at timestamptz not null default now(), unique(start_date,revision,action));
create table if not exists year_end_legacy (id text primary key, journal_id text not null unique, treatment text not null check(treatment in ('CLOSING','ORDINARY')), reason text not null, actor text not null, created_at timestamptz not null default now());
create or replace function sjmr_year_end_immutable() returns trigger language plpgsql as $$
 begin raise exception 'Year-end history is immutable. Use Year-End Closing to reopen the year.'; end $$;
drop trigger if exists year_end_immutable on year_end_runs;
create trigger year_end_immutable before update or delete on year_end_runs for each row execute function sjmr_year_end_immutable();
drop trigger if exists year_end_legacy_immutable on year_end_legacy;
create trigger year_end_legacy_immutable before update or delete on year_end_legacy for each row execute function sjmr_year_end_immutable();
create or replace function sjmr_year_end_account_lock() returns trigger language plpgsql as $$
 begin
 if tg_op='UPDATE' and to_jsonb(old)=to_jsonb(new) then return new; end if;
 update year_end_guard set revision=revision+1 where id='company';
 if tg_op='DELETE' or (to_jsonb(old)->>'code',to_jsonb(old)->>'type') is distinct from (to_jsonb(new)->>'code',to_jsonb(new)->>'type') then
 if exists(select 1 from year_end_periods where status='CLOSED') then
 if exists(select 1 from voucher_lines l join vouchers v on v.id=l.voucher_id join year_end_periods p on v.voucher_date between p.start_date and p.end_date and p.status='CLOSED' where l.account_code=old.code) then raise exception 'Account classification is used by a closed year.'; end if; end if;
 end if;
 if tg_op='DELETE' then return old; else return new; end if; end $$;
drop trigger if exists year_end_account_lock on accounts;
create trigger year_end_account_lock before update or delete on accounts for each row execute function sjmr_year_end_account_lock();
create or replace function sjmr_year_end_calendar() returns trigger language plpgsql as $$
 begin
 if tg_op='DELETE' and exists(select 1 from year_end_runs) then raise exception 'Year-end configuration has immutable closing history.'; end if;
 if exists(select 1 from year_end_runs) and
 (old.start_month,old.start_day,old.first_date,old.equity_code,old.confirmed) is distinct from
 (new.start_month,new.start_day,new.first_date,new.equity_code,new.confirmed) then
 raise exception 'Closing history exists. Calendar and equity mapping cannot be changed here.';
 end if; update year_end_guard set revision=revision+1 where id='company'; if tg_op='DELETE' then return old; else return new; end if; end $$;
drop trigger if exists year_end_calendar on year_end_config;
create trigger year_end_calendar before update or delete on year_end_config for each row execute function sjmr_year_end_calendar();
create or replace function sjmr_year_end_financial_lock() returns trigger language plpgsql as $$
 declare r jsonb; d date; owner_id text; locked_year text; v_id text; direction integer;
 begin
 -- Every company financial writer and closing transaction share this row lock.
 if tg_op='UPDATE' and to_jsonb(old)=to_jsonb(new) then return new; end if;
 update year_end_guard set revision=revision+1 where id='company';
 for direction in 1..2 loop
 if direction=1 and tg_op='INSERT' then continue; end if;
 if direction=2 and tg_op='DELETE' then continue; end if;
 if direction=1 then r=to_jsonb(old); else r=to_jsonb(new); end if;
 if tg_table_name='vouchers' then v_id=r->>'id';
 elsif tg_table_name='voucher_lines' then v_id=r->>'voucher_id';
 else v_id=null; end if;
 if v_id is not null and exists(select 1 from year_end_runs where journal_id=v_id) then
 raise exception 'System closing journals cannot be edited. Reopen the year through Year-End Closing.'; end if;
 if not exists(select 1 from year_end_periods where status='CLOSED') then continue; end if;
 if tg_table_name='document_tax' then
 case r->>'doc_type'
 when 'invoice' then select invoice_date into d from invoices where id=r->>'doc_id';
 when 'purchase' then select purchase_date into d from purchases where id=r->>'doc_id';
 when 'credit_note' then select credit_date into d from credit_notes where id=r->>'doc_id';
 when 'debit_note' then select debit_date into d from debit_notes where id=r->>'doc_id';
 else raise exception 'Unrecognized tax source in closed-period books'; end case;
 elsif tg_nargs=1 then d=nullif(r->>tg_argv[0],'')::date;
 else
 owner_id=r->>tg_argv[0];
 execute format('select %I::date from %I where id=$1',tg_argv[2],tg_argv[1]) into d using owner_id;
 end if;
 select start_date::text into locked_year from year_end_periods where status='CLOSED' and d between start_date and end_date limit 1;
 if locked_year is not null then
 if tg_op='UPDATE' and tg_table_name='stock_shortages' and (to_jsonb(old)-'qty_open')=(to_jsonb(new)-'qty_open') then continue; end if;
 if tg_op='UPDATE' and tg_table_name='stock_layers' and (to_jsonb(old)-array['qty_left','value_left'])=(to_jsonb(new)-array['qty_left','value_left']) then continue; end if;
 -- Future collections/payments may refresh outstanding balances on an old document.
 if tg_op='UPDATE' and tg_table_name in ('invoices','purchases') and
 (to_jsonb(old)-array['paid_amount','balance','status','updated_at'])=(to_jsonb(new)-array['paid_amount','balance','status','updated_at']) and
 ((to_jsonb(old)->>'status')=(to_jsonb(new)->>'status') or ((to_jsonb(old)->>'status') in ('ISSUED','PAID','PARTIAL','PARTIALLY_PAID') and (to_jsonb(new)->>'status') in ('ISSUED','PAID','PARTIAL','PARTIALLY_PAID'))) then continue; end if;
 raise exception 'Financial year starting % is closed. Reopen it before changing dated transactions.',locked_year;
 end if;
 end loop;
 if tg_op='DELETE' then return old; else return new; end if;
 end $$;
do $guard$ begin if to_regclass('public.vouchers') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on vouchers$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on vouchers for each row execute function sjmr_year_end_financial_lock('voucher_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.voucher_lines') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on voucher_lines$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on voucher_lines for each row execute function sjmr_year_end_financial_lock('voucher_id','vouchers','voucher_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.invoices') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on invoices$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on invoices for each row execute function sjmr_year_end_financial_lock('invoice_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.invoice_items') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on invoice_items$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on invoice_items for each row execute function sjmr_year_end_financial_lock('invoice_id','invoices','invoice_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.purchases') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on purchases$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on purchases for each row execute function sjmr_year_end_financial_lock('purchase_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.purchase_items') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on purchase_items$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on purchase_items for each row execute function sjmr_year_end_financial_lock('purchase_id','purchases','purchase_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.receipts') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on receipts$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on receipts for each row execute function sjmr_year_end_financial_lock('receipt_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.receipt_allocations') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on receipt_allocations$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on receipt_allocations for each row execute function sjmr_year_end_financial_lock('receipt_id','receipts','receipt_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.vendor_payments') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on vendor_payments$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on vendor_payments for each row execute function sjmr_year_end_financial_lock('payment_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.vendor_payment_allocations') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on vendor_payment_allocations$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on vendor_payment_allocations for each row execute function sjmr_year_end_financial_lock('payment_id','vendor_payments','payment_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.credit_notes') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on credit_notes$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on credit_notes for each row execute function sjmr_year_end_financial_lock('credit_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.debit_notes') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on debit_notes$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on debit_notes for each row execute function sjmr_year_end_financial_lock('debit_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_movements') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_movements$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_movements for each row execute function sjmr_year_end_financial_lock('move_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.inventory_adjustments') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on inventory_adjustments$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on inventory_adjustments for each row execute function sjmr_year_end_financial_lock('adjust_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.inventory_adjustment_lines') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on inventory_adjustment_lines$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on inventory_adjustment_lines for each row execute function sjmr_year_end_financial_lock('adjustment_id','inventory_adjustments','adjust_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_value_events') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_value_events$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_value_events for each row execute function sjmr_year_end_financial_lock('event_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.payroll_runs') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on payroll_runs$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on payroll_runs for each row execute function sjmr_year_end_financial_lock('period_to')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.payroll_run_lines') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on payroll_run_lines$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on payroll_run_lines for each row execute function sjmr_year_end_financial_lock('payroll_run_id','payroll_runs','period_to')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.advance_recoveries') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on advance_recoveries$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on advance_recoveries for each row execute function sjmr_year_end_financial_lock('payroll_run_id','payroll_runs','period_to')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.employee_payments') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on employee_payments$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on employee_payments for each row execute function sjmr_year_end_financial_lock('payment_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.employee_advances') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on employee_advances$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on employee_advances for each row execute function sjmr_year_end_financial_lock('entry_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.employee_timesheets') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on employee_timesheets$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on employee_timesheets for each row execute function sjmr_year_end_financial_lock('work_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.tax_return_settlements') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on tax_return_settlements$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on tax_return_settlements for each row execute function sjmr_year_end_financial_lock('posting_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.tax_return_payments') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on tax_return_payments$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on tax_return_payments for each row execute function sjmr_year_end_financial_lock('payment_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.tax_return_adjustments') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on tax_return_adjustments$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on tax_return_adjustments for each row execute function sjmr_year_end_financial_lock('posting_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.document_tax') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on document_tax$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on document_tax for each row execute function sjmr_year_end_financial_lock('doc_id')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.party_balance_fixes') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on party_balance_fixes$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on party_balance_fixes for each row execute function sjmr_year_end_financial_lock('fix_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_layers') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_layers$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_layers for each row execute function sjmr_year_end_financial_lock('layer_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_alloc') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_alloc$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_alloc for each row execute function sjmr_year_end_financial_lock('issue_move_id','stock_movements','move_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_shortage_settles') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_shortage_settles$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_shortage_settles for each row execute function sjmr_year_end_financial_lock('settle_date')$ddl$; end if; end $guard$;
do $guard$ begin if to_regclass('public.stock_shortages') is not null then execute $ddl$drop trigger if exists year_end_financial_lock on stock_shortages$ddl$; execute $ddl$create trigger year_end_financial_lock before insert or update or delete on stock_shortages for each row execute function sjmr_year_end_financial_lock('short_date')$ddl$; end if; end $guard$;
