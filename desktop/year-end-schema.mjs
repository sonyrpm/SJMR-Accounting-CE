/** Company-scoped closing schema and database-enforced financial period locks. */
export const yearEndStatements = [
  `create table if not exists year_end_config (
 id text primary key default 'company' check(id='company'), enabled boolean not null default false,
 start_month integer not null default 1 check(start_month between 1 and 12),
 start_day integer not null default 1 check(start_day between 1 and 31),
 first_date date, equity_code text not null default '', confirmed boolean not null default false)`,
  `insert into year_end_config(id) values('company') on conflict do nothing`,
  `create table if not exists year_end_guard (id text primary key, revision bigint not null default 0)`,
  `insert into year_end_guard(id) values('company') on conflict do nothing`,
  `create table if not exists year_end_periods (
 id text primary key, start_date date not null unique, end_date date not null,
 status text not null check(status in ('CLOSED','REOPENED')), revision integer not null,
 close_id text not null, check(start_date<=end_date))`,
  `create table if not exists year_end_runs (
 id text primary key, request_key text not null unique, start_date date not null, end_date date not null,
 revision integer not null, action text not null check(action in ('CLOSE','REOPEN')),
 journal_id text unique, linked_run_id text, equity_code text not null,
 backup_ref text not null, snapshot text not null, actor text not null, reason text not null default '',
 created_at timestamptz not null default now(), unique(start_date,revision,action))`,
  `create table if not exists year_end_legacy (id text primary key, journal_id text not null unique, treatment text not null check(treatment in ('CLOSING','ORDINARY')), reason text not null, actor text not null, created_at timestamptz not null default now())`,
  `create or replace function sjmr_year_end_immutable() returns trigger language plpgsql as $$
 begin raise exception 'Year-end history is immutable. Use Year-End Closing to reopen the year.'; end $$`,
  `drop trigger if exists year_end_immutable on year_end_runs`,
  `create trigger year_end_immutable before update or delete on year_end_runs for each row execute function sjmr_year_end_immutable()`,
  `drop trigger if exists year_end_legacy_immutable on year_end_legacy`,
  `create trigger year_end_legacy_immutable before update or delete on year_end_legacy for each row execute function sjmr_year_end_immutable()`,
  `create or replace function sjmr_year_end_period_guard() returns trigger language plpgsql as $$
 begin
 if tg_op='DELETE' then if exists(select 1 from year_end_runs) then raise exception 'Year-end periods cannot be deleted.'; end if; return old; end if;
 if tg_op='INSERT' then return new; end if;
 if (old.id,old.start_date,old.end_date,old.close_id) is distinct from (new.id,new.start_date,new.end_date,new.close_id) and old.status=new.status then raise exception 'Year-end periods cannot be rewritten.'; end if;
 if old.status is distinct from new.status then
 if not exists(select 1 from year_end_runs where start_date=new.start_date and revision=new.revision and action=case when new.status='REOPENED' then 'REOPEN' else 'CLOSE' end and created_at=now()) then
 raise exception 'A closed year can only be reopened or closed through Year-End Closing.'; end if;
 end if;
 return new; end $$`,
  `drop trigger if exists year_end_period_guard on year_end_periods`,
  `create constraint trigger year_end_period_guard after insert or update or delete on year_end_periods deferrable initially deferred for each row execute function sjmr_year_end_period_guard()`,
  `create or replace function sjmr_year_end_account_lock() returns trigger language plpgsql as $$
 begin
 if tg_op='UPDATE' and to_jsonb(old)=to_jsonb(new) then return new; end if;
 if coalesce(current_setting('sjmr.year_guard_tx',true),'')<>txid_current()::text then update year_end_guard set revision=revision+1 where id='company'; perform set_config('sjmr.year_guard_tx',txid_current()::text,true); end if;
 if tg_op='DELETE' or (to_jsonb(old)->>'code',to_jsonb(old)->>'type') is distinct from (to_jsonb(new)->>'code',to_jsonb(new)->>'type') then
 if exists(select 1 from year_end_periods where status='CLOSED') then
 if exists(select 1 from voucher_lines l join vouchers v on v.id=l.voucher_id join year_end_periods p on v.voucher_date between p.start_date and p.end_date and p.status='CLOSED' where l.account_code=old.code) then raise exception 'Account classification is used by a closed year.'; end if; end if;
 end if;
 if tg_op='DELETE' then return old; else return new; end if; end $$`,
  `drop trigger if exists year_end_account_lock on accounts`,
  `create trigger year_end_account_lock before update or delete on accounts for each row execute function sjmr_year_end_account_lock()`,
  `create or replace function sjmr_year_end_calendar() returns trigger language plpgsql as $$
 begin
 if tg_op='DELETE' and exists(select 1 from year_end_runs) then raise exception 'Year-end configuration has immutable closing history.'; end if;
 if exists(select 1 from year_end_runs) and
 (old.start_month,old.start_day,old.first_date,old.equity_code,old.confirmed) is distinct from
 (new.start_month,new.start_day,new.first_date,new.equity_code,new.confirmed) then
 raise exception 'Closing history exists. Calendar and equity mapping cannot be changed here.';
 end if; if coalesce(current_setting('sjmr.year_guard_tx',true),'')<>txid_current()::text then update year_end_guard set revision=revision+1 where id='company'; perform set_config('sjmr.year_guard_tx',txid_current()::text,true); end if; if tg_op='DELETE' then return old; else return new; end if; end $$`,
  `drop trigger if exists year_end_calendar on year_end_config`,
  `create trigger year_end_calendar before update or delete on year_end_config for each row execute function sjmr_year_end_calendar()`,
  `create or replace function sjmr_year_end_financial_lock() returns trigger language plpgsql as $$
 declare r jsonb; d date; layer_d date; owner_id text; locked_year text; v_id text; direction integer;
 begin
 -- Every company financial writer and closing transaction share this row lock.
 if tg_op='UPDATE' and to_jsonb(old)=to_jsonb(new) then return new; end if;
 if coalesce(current_setting('sjmr.year_guard_tx',true),'')<>txid_current()::text then update year_end_guard set revision=revision+1 where id='company'; perform set_config('sjmr.year_guard_tx',txid_current()::text,true); end if;

 -- Nothing to enforce before the first closing: only the change counter above is needed.
 if not exists(select 1 from year_end_runs) and not exists(select 1 from year_end_periods where status='CLOSED') then if tg_op='DELETE' then return old; else return new; end if; end if;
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
 -- Stock bought in an open year can give an old sale its final cost (cost reconciliation): only the cost columns of the old movement change, and the allocation rows come from a layer dated in an open year. The correcting journal itself is dated in the open year.
 if tg_op='UPDATE' and tg_table_name='stock_movements' and (to_jsonb(old)-array['cost_amount','unit_cost'])=(to_jsonb(new)-array['cost_amount','unit_cost']) then continue; end if;
 if tg_op='INSERT' and tg_table_name='stock_alloc' then
 select layer_date into layer_d from stock_layers where id=r->>'layer_id';
 if layer_d is not null and not exists(select 1 from year_end_periods where status='CLOSED' and layer_d between start_date and end_date) then continue; end if;
 end if;
 if tg_op='UPDATE' and tg_table_name='stock_layers' and (to_jsonb(old)-array['qty_left','value_left'])=(to_jsonb(new)-array['qty_left','value_left']) then continue; end if;
 -- Future collections/payments and credit / debit notes dated in an open year may refresh the settled amounts of an old document.
 if tg_op='UPDATE' and tg_table_name in ('invoices','purchases') and
 (to_jsonb(old)-array['paid_amount','balance','status','updated_at','credit_amount','debit_amount','excess_credit'])=(to_jsonb(new)-array['paid_amount','balance','status','updated_at','credit_amount','debit_amount','excess_credit']) and
 ((to_jsonb(old)->>'status')=(to_jsonb(new)->>'status') or ((to_jsonb(old)->>'status') in ('ISSUED','PAID','PARTIAL','PARTIALLY_PAID') and (to_jsonb(new)->>'status') in ('ISSUED','PAID','PARTIAL','PARTIALLY_PAID'))) then continue; end if;
 -- Fix 768: the Simple receipt print choice is not a financial figure.
 if tg_op='UPDATE' and tg_table_name='receipts' and (to_jsonb(old)-array['simple_receipt'])=(to_jsonb(new)-array['simple_receipt']) then continue; end if;
 -- Fix 957: the certificate number of a tax kept back often arrives after the year was closed. No figure changes.
 if tg_op='UPDATE' and tg_table_name in ('receipts','vendor_payments') and (to_jsonb(old)-array['wht_certs'])=(to_jsonb(new)-array['wht_certs']) then continue; end if;
 raise exception 'Financial year starting % is closed. Reopen it before changing dated transactions.',locked_year;
 end if;
 end loop;
 if tg_op='DELETE' then return old; else return new; end if;
 end $$`,
];

// Dated source rows and their children are guarded as well as the final journal.
export const yearEndLocks = [
  ["vouchers", "voucher_date"],
  ["voucher_lines", "voucher_id", "vouchers", "voucher_date"],
  ["invoices", "invoice_date"],
  ["invoice_items", "invoice_id", "invoices", "invoice_date"],
  ["purchases", "purchase_date"],
  ["purchase_items", "purchase_id", "purchases", "purchase_date"],
  ["receipts", "receipt_date"],
  ["receipt_allocations", "receipt_id", "receipts", "receipt_date"],
  ["vendor_payments", "payment_date"],
  [
    "vendor_payment_allocations",
    "payment_id",
    "vendor_payments",
    "payment_date",
  ],
  ["credit_notes", "credit_date"],
  ["credit_note_items", "credit_note_id", "credit_notes", "credit_date"],
  ["debit_notes", "debit_date"],
  ["stock_movements", "move_date"],
  ["inventory_adjustments", "adjust_date"],
  [
    "inventory_adjustment_lines",
    "adjustment_id",
    "inventory_adjustments",
    "adjust_date",
  ],
  ["stock_value_events", "event_date"],
  ["payroll_runs", "period_to"],
  ["payroll_run_lines", "payroll_run_id", "payroll_runs", "period_to"],
  ["advance_recoveries", "payroll_run_id", "payroll_runs", "period_to"],
  ["employee_payments", "payment_date"],
  ["employee_advances", "entry_date"],
  ["employee_timesheets", "work_date"],
  ["tax_return_settlements", "posting_date"],
  ["tax_return_payments", "payment_date"],
  ["tax_return_adjustments", "posting_date"],
  ["document_tax", "doc_id"],
  ["party_balance_fixes", "fix_date"],
  ["stock_layers", "layer_date"],
  ["stock_alloc", "issue_move_id", "stock_movements", "move_date"],
  ["stock_shortage_settles", "settle_date"],
  ["stock_shortages", "short_date"],
];

/** @param {{query: (text:string, params?:unknown[]) => Promise<any>}} sql */
export async function ensureYearEndTables(sql) {
  for (const statement of yearEndStatements) await sql.query(statement);
  for (const [table, ...args] of yearEndLocks) {
    const have = await sql.query(
      "select 1 from information_schema.tables where table_schema='public' and table_name=$1",
      [table],
    );
    if (!have.length) continue;
    await sql.query(
      `drop trigger if exists year_end_financial_lock on ${table}`,
    );
    await sql.query(
      `create trigger year_end_financial_lock before insert or update or delete on ${table} for each row execute function sjmr_year_end_financial_lock(${args.map((a) => `'${a}'`).join(",")})`,
    );
  }
}
