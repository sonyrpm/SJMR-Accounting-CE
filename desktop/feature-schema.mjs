import { ensureManufacturingTables } from "./manufacturing-schema.mjs";
import { SAVE_REQUEST_STATEMENTS } from "./save-requests.mjs";
import { ensureYearEndTables } from "./year-end-schema.mjs";
import { renameLegacyImporterTables } from "./legacy-names.mjs";
/**
 * Additive schema for feature tables that older company books may not have yet.
 * Creating these tables does not enable a module, post a journal, or import data.
 * Statements stay idempotent: create if missing, add a column if missing, never drop.
 */

const tallyStatements = [
  `create table if not exists tally_maps (
      id text primary key,
      kind text not null,
      source_name text not null,
      target_code text not null default '',
      target_id text not null default '',
      target_label text not null default ''
    )`,
  "create unique index if not exists tally_maps_kind_source on tally_maps (kind, source_name)",
  `create table if not exists tally_imports (
      id text primary key,
      file_hash text not null default '',
      voucher_count integer not null default 0,
      total_debit double precision not null default 0,
      total_credit double precision not null default 0,
      backup_ref text not null default '',
      result text not null default '',
      created_at timestamptz default now()
    )`,
  `create table if not exists tally_import_vouchers (
      id text primary key,
      batch_id text not null,
      identity text not null,
      tally_guid text not null default '',
      voucher_no text not null default '',
      voucher_date text not null default '',
      amount text not null default '',
      journal_id text not null default ''
    )`,
  "create unique index if not exists tally_import_identity on tally_import_vouchers (identity)",
  "alter table tally_import_vouchers add column if not exists doc_kind text not null default ''",
  "alter table tally_import_vouchers add column if not exists target_id text not null default ''",
  "alter table tally_import_vouchers add column if not exists file_hash text not null default ''",
  "alter table tally_import_vouchers add column if not exists party_name text not null default ''",
  "alter table tally_import_vouchers add column if not exists fingerprint text not null default ''",
  "alter table tally_import_vouchers add column if not exists status text not null default ''",
  "alter table tally_import_vouchers add column if not exists source_type text not null default ''",
];

const cwvStatements = [
  `create table if not exists cwv_maps (
      id text primary key,
      kind text not null,
      source_key text not null,
      target_id text not null default '',
      target_code text not null default '',
      target_label text not null default ''
    )`,
  "create unique index if not exists cwv_maps_kind_source on cwv_maps (kind, source_key)",
  `create table if not exists cwv_imports (
      id text primary key,
      file_hash text not null default '',
      firm_id text not null default '',
      firm_name text not null default '',
      category text not null default '',
      created_count integer not null default 0,
      skipped_count integer not null default 0,
      backup_ref text not null default '',
      created_at timestamptz default now()
    )`,
  `create table if not exists cwv_import_rows (
      id text primary key,
      batch_id text not null,
      identity text not null,
      firm_id text not null default '',
      source_table text not null,
      source_id text not null default '',
      doc_kind text not null default '',
      source_number text not null default '',
      source_date text not null default '',
      target_id text not null default '',
      journal_id text not null default '',
      file_hash text not null default '',
      status text not null default '',
      amount text not null default ''
    )`,
  "create unique index if not exists cwv_import_identity on cwv_import_rows (identity)",
  // QuickBooks: which QuickBooks transaction became which document, so a document is recognised by this record and not by its Notes text.
  `create table if not exists quickbooks_imported_docs (
      id text primary key,
      kind text not null,
      txn_id text not null,
      doc_id text not null default '',
      created_at timestamptz default now()
    )`,
  "create unique index if not exists quickbooks_imported_docs_txn on quickbooks_imported_docs (kind, txn_id)",
  `create table if not exists cwv_line_units (
      id text primary key,
      target_line_id text not null default '',
      source_line_id text not null default '',
      source_unit text not null default '',
      source_qty text not null default '',
      source_rate text not null default '',
      mapping_id text not null default '',
      applied_factor text not null default '',
      target_unit text not null default '',
      target_qty text not null default '',
      target_rate text not null default ''
    )`,
  "alter table cwv_line_units add column if not exists source_free_qty text not null default ''",
  "alter table cwv_line_units add column if not exists factor_s text not null default ''",
  "alter table cwv_line_units add column if not exists factor_t text not null default ''",
  "alter table cwv_line_units add column if not exists display_unit text not null default ''",
  "alter table cwv_line_units add column if not exists decision text not null default ''",
  "alter table cwv_line_units add column if not exists algorithm text not null default ''",
  "alter table cwv_line_units add column if not exists file_hash text not null default ''",
  "alter table cwv_line_units add column if not exists firm_id text not null default ''",
  "alter table cwv_line_units add column if not exists source_item_id text not null default ''",
  `create table if not exists asset_dep_conversions (
      id text primary key,
      original_voucher_id text not null,
      original_line_id text not null default '',
      asset_id text not null default '',
      amount double precision not null default 0,
      reclass_voucher_id text not null default '',
      status text not null default '',
      created_at timestamptz default now()
    )`,
  "create unique index if not exists asset_dep_conversions_live on asset_dep_conversions (original_voucher_id) where status = 'posted'",
];

const stockStatements = [
  `create table if not exists stock_layers (
      id text primary key,
      item_id text not null,
      source_ref text,
      source_type text,
      source_id text,
      layer_date text,
      seq integer not null default 0,
      qty_in double precision not null,
      qty_left double precision not null,
      unit_cost double precision not null,
      value_left double precision not null,
      created_at timestamptz default now()
    )`,
  "alter table stock_layers add column if not exists source_id text",
  "create index if not exists stock_layers_item_idx on stock_layers (item_id, layer_date, seq)",
  "create index if not exists stock_layers_source_idx on stock_layers (source_id, source_type)",
  `create table if not exists stock_alloc (
      id text primary key,
      item_id text not null,
      issue_ref text,
      issue_move_id text,
      layer_id text,
      qty double precision not null,
      unit_cost double precision not null,
      value double precision not null,
      source_type text,
      source_id text,
      created_at timestamptz default now()
    )`,
  "alter table stock_alloc add column if not exists source_type text",
  "alter table stock_alloc add column if not exists source_id text",
  "create index if not exists stock_alloc_issue_idx on stock_alloc (issue_ref)",
  "create index if not exists stock_alloc_move_idx on stock_alloc (issue_move_id)",
  "create index if not exists stock_alloc_source_idx on stock_alloc (source_id, source_type)",
  // Fix 120: a sale that goes out before the stock exists is a shortage with a provisional cost; the cost is corrected when stock arrives.
  `create table if not exists stock_shortages (
      id text primary key,
      item_id text not null,
      move_id text,
      source_type text,
      source_id text,
      source_ref text,
      short_date text,
      qty_short double precision not null,
      qty_open double precision not null,
      unit_cost double precision not null default 0,
      amount double precision not null default 0,
      created_at timestamptz default now()
    )`,
  "create index if not exists stock_shortages_item_idx on stock_shortages (item_id, short_date)",
  "create index if not exists stock_shortages_source_idx on stock_shortages (source_id)",
  // Fix 468: supplier e-invoices received through the provider (one row per provider transaction; the bill is made by the user)
  `create table if not exists einvoice_inbox (
      id text primary key,
      provider text not null,
      environment text not null,
      transaction_id text not null,
      received_at text,
      sender_peppol_id text,
      sender_name text,
      doc_kind text,
      doc_no text,
      issue_date text,
      currency text,
      seller_trn text,
      net_amount double precision,
      vat_amount double precision,
      total double precision,
      xml text,
      pdf_available boolean not null default false,
      problem text,
      status text not null default 'NEW',
      purchase_id text,
      fetched_at timestamptz default now(),
      updated_at timestamptz default now()
    )`,
  "create index if not exists einvoice_inbox_status_idx on einvoice_inbox (status, received_at)",
  // Fix 667: one row per COH Excel send (sent / failed / marked as not sent), for the history and the check.
  `create table if not exists coh_send_log (
      id text primary key,
      kind text not null default '',
      doc_id text not null default '',
      voucher_no text not null default '',
      party_name text not null default '',
      amount double precision not null default 0,
      account text not null default '',
      needle text not null default '',
      sheet text not null default '',
      target text not null default '',
      rows_written integer not null default 0,
      status text not null default '',
      message text not null default '',
      user_name text not null default '',
      created_at timestamptz default now()
    )`,
  "create index if not exists coh_send_log_created_idx on coh_send_log (created_at)",
  // Fix 276: one row per bulk edit (what was asked, and every old / new value) so a bulk edit can be undone.
  `create table if not exists bulk_edit_runs (
      id text primary key,
      kind text not null default 'items',
      title text,
      spec text,
      rows_total integer not null default 0,
      rows_changed integer not null default 0,
      rows_refused integer not null default 0,
      snapshot text,
      created_by text,
      created_by_name text,
      created_at timestamptz default now(),
      undone_at timestamptz,
      undone_by text
    )`,
  // Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity
  `create table if not exists price_lists (
      id text primary key,
      name text not null,
      pct numeric(9,4) not null default 0,
      is_active boolean not null default true,
      created_at timestamptz default now()
    )`,
  `create table if not exists price_list_items (
      id text primary key,
      list_id text not null,
      item_id text not null,
      price numeric(18,4) not null,
      updated_at timestamptz default now()
    )`,
  `create table if not exists repeat_invoices (
      id text primary key,
      customer_id text not null,
      title text not null default '',
      payload text not null,
      every_n integer not null default 1,
      every_unit text not null default 'MONTH',
      start_date date not null,
      next_date date not null,
      end_date date,
      is_active boolean not null default true,
      source_invoice_id text,
      created_by text,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    )`,
  `create table if not exists repeat_invoice_runs (
      id text primary key,
      plan_id text not null,
      due_date date not null,
      status text not null default 'MADE',
      invoice_id text,
      invoice_no text not null default '',
      amount numeric(18,3) not null default 0,
      made_by text,
      made_at timestamptz default now()
    )`,
  `create table if not exists payment_reminders (
      id text primary key,
      customer_id text not null,
      channel text not null,
      amount numeric(18,3) not null default 0,
      invoices integer not null default 0,
      body text not null default '',
      ok boolean not null default true,
      note text not null default '',
      sent_by text,
      sent_at timestamptz default now()
    )`,
  `create table if not exists employee_leaves (
      id text primary key,
      employee_id text not null,
      kind text not null,
      from_date date not null,
      to_date date not null,
      days numeric(9,2) not null default 0,
      note text not null default '',
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists staff_provisions (
      id text primary key,
      up_to date not null,
      journal_id text,
      gratuity numeric(18,3) not null default 0,
      leave_pay numeric(18,3) not null default 0,
      report text not null default '[]',
      status text not null default 'POSTED',
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists employee_settlements (
      id text primary key,
      employee_id text not null,
      last_day date not null,
      pay_date date not null,
      gratuity numeric(18,3) not null default 0,
      leave_pay numeric(18,3) not null default 0,
      net numeric(18,3) not null default 0,
      cash_account text not null default '',
      journal_id text,
      report text not null default '{}',
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists employee_settlement_recoveries (
      id text primary key,
      settlement_id text not null,
      employee_advance_id text not null,
      amount numeric(18,3) not null
    )`,
  `create unique index if not exists price_lists_name_uidx on price_lists (lower(name))`,
  `create unique index if not exists price_list_items_uidx on price_list_items (list_id, item_id)`,
  `create index if not exists repeat_invoices_next_idx on repeat_invoices (next_date) where is_active`,
  `create unique index if not exists repeat_invoice_runs_uidx on repeat_invoice_runs (plan_id, due_date)`,
  `create index if not exists payment_reminders_customer_idx on payment_reminders (customer_id, sent_at)`,
  `create index if not exists employee_leaves_employee_idx on employee_leaves (employee_id, from_date)`,
  `create unique index if not exists employee_settlements_uidx on employee_settlements (employee_id)`,
  `create index if not exists employee_settlement_recoveries_idx on employee_settlement_recoveries (employee_advance_id)`,
  // Fix 935: bank reconciliation
  `create table if not exists bank_recons (
      id text primary key,
      account_code text not null,
      end_date date not null,
      closing numeric(18,3) not null default 0,
      start_date date not null,
      start_balance numeric(18,3) not null default 0,
      status text not null default 'OPEN',
      report text,
      finished_by text,
      finished_at timestamptz,
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists bank_lines (
      id text primary key,
      account_code text not null,
      line_date date not null,
      descr text not null default '',
      cheque_no text not null default '',
      amount numeric(18,3) not null,
      balance numeric(18,3),
      group_id text not null default '',
      refused text not null default '',
      recon_id text,
      import_id text,
      sort_order integer not null default 0,
      created_at timestamptz default now()
    )`,
  `create table if not exists bank_ticks (
      id text primary key,
      account_code text not null,
      voucher_id text not null,
      line_id text not null,
      source_type text not null default '',
      source_id text not null default '',
      entry_date date not null,
      amount numeric(18,3) not null,
      group_id text not null default '',
      how text not null default '',
      recon_id text,
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists bank_rules (
      id text primary key,
      account_code text not null,
      kind text not null,
      match_text text not null default '',
      value text not null default '{}',
      updated_at timestamptz default now()
    )`,
  `create unique index if not exists bank_recons_open_uidx on bank_recons (account_code) where status = 'OPEN'`,
  `create index if not exists bank_lines_account_idx on bank_lines (account_code, line_date)`,
  `create unique index if not exists bank_ticks_line_uidx on bank_ticks (line_id)`,
  `create index if not exists bank_ticks_voucher_idx on bank_ticks (voucher_id)`,
  `create unique index if not exists bank_rules_uidx on bank_rules (account_code, kind, match_text)`,
  // Fix 787: petty cash sheets (people, entries, month posts); the company accounts change only when a month is posted.
  `create table if not exists petty_cash_people (
      id text primary key,
      name text not null,
      opening numeric(18,3) not null default 0,
      opening_date date,
      is_active boolean not null default true,
      sort_order integer not null default 0,
      created_by text,
      created_at timestamptz default now()
    )`,
  `create table if not exists petty_cash_entries (
      id text primary key,
      person_id text not null,
      entry_date date not null,
      kind text not null,
      description text not null default '',
      calc text not null default '',
      amount numeric(18,3) not null default 0,
      lines text,
      from_account text not null default '',
      voucher_id text,
      coh_exported_at timestamptz,
      post_id text,
      entry_time text not null default '',
      created_by text,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    )`,
  `create table if not exists petty_cash_posts (
      id text primary key,
      month text not null,
      voucher_id text,
      jv_no text,
      cash_account text not null default '',
      total numeric(18,3) not null default 0,
      entries integer not null default 0,
      posted_by text,
      posted_by_name text,
      posted_at timestamptz default now(),
      undone_at timestamptz,
      undone_by text,
      undone_reason text
    )`,
  "alter table petty_cash_entries add column if not exists purchase_id text",
  "alter table petty_cash_entries add column if not exists bill_pending boolean default false",
  "alter table petty_cash_entries add column if not exists payment_id text",
  "alter table petty_cash_entries add column if not exists receipt_file text",
  "alter table petty_cash_entries add column if not exists excluded_reason text",
  "create unique index if not exists petty_cash_purchase_idx on petty_cash_entries(purchase_id)",
  "create unique index if not exists petty_cash_payment_idx on petty_cash_entries(payment_id)",
  "alter table petty_cash_people add column if not exists float_limit numeric(18,3)",
  "alter table petty_cash_people add column if not exists opening_voucher text",
  "create table if not exists petty_cash_controls (id text primary key, value text not null)",
  "alter table petty_cash_entries add column if not exists purchase_bill boolean not null default false",
  "alter table petty_cash_entries add column if not exists bill_number text not null default ''",
  "alter table petty_cash_entries add column if not exists entry_time text not null default ''",
  "create index if not exists petty_cash_entries_person_idx on petty_cash_entries (person_id, entry_date)",
  "create index if not exists petty_cash_entries_post_idx on petty_cash_entries (post_id)",
  "create index if not exists petty_cash_posts_month_idx on petty_cash_posts (month)",
  // Fix 334: who created a document (internal, never shown on a screen); the printed signature follows the creator.
  // Fix 357: extra India GST fields of a tax invoice (ship-to, transport, e-way bill, IRN / Ack / signed QR), JSON text per document.
  `create table if not exists gst_doc_extra (
      doc_type text not null,
      doc_id text not null,
      data text not null default '{}',
      updated_at timestamptz default now(),
      primary key (doc_type, doc_id)
    )`,
  `create table if not exists document_creators (
      doc_type text not null,
      doc_id text not null,
      user_id text not null,
      created_at timestamptz default now(),
      primary key (doc_type, doc_id)
    )`,
  `create table if not exists developer_actions (
      id text primary key,
      action text not null,
      entity_type text,
      entity_id text,
      entity_no text,
      on_behalf_user_id text,
      on_behalf_name text,
      reason text,
      detail text,
      created_at timestamptz default now()
    )`,
  `create table if not exists stock_shortage_settles (
      id text primary key,
      shortage_id text not null,
      kind text not null,
      qty double precision not null,
      unit_cost double precision not null default 0,
      amount double precision not null default 0,
      adjust double precision not null default 0,
      source_type text,
      source_id text,
      source_ref text,
      layer_id text,
      voucher_id text,
      settle_date text,
      created_at timestamptz default now()
    )`,
  "create index if not exists stock_shortage_settles_shortage_idx on stock_shortage_settles (shortage_id)",
  "create index if not exists stock_shortage_settles_source_idx on stock_shortage_settles (source_id)",
  `create table if not exists inventory_adjustments (
      id text primary key,
      reference_no text not null,
      adjust_date date not null,
      mode text not null,
      purpose text not null,
      qty_entry text not null default 'ISSUE',
      account_code text not null,
      customer_id text not null default '',
      job_id text not null default '',
      memo text not null default '',
      tax_decision text not null default '',
      tax_note text not null default '',
      tax_ref text not null default '',
      status text not null default 'POSTED',
      client_request_id text not null default '',
      voucher_id text not null default '',
      created_by text,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    )`,
  // Fix 448: a deleted adjustment keeps its number and the next one may reuse it (migration 0056), so the number
  // is unique only among rows that are not DELETED. The old full index broke the PostgreSQL move and a books start.
  "drop index if exists inventory_adjustments_ref_uidx",
  "create unique index if not exists inventory_adjustments_active_ref_uidx on inventory_adjustments (reference_no) where status <> 'DELETED'",
  "create unique index if not exists inventory_adjustments_req_uidx on inventory_adjustments (client_request_id) where client_request_id <> ''",
  `create table if not exists inventory_adjustment_lines (
      id text primary key,
      adjustment_id text not null,
      item_id text not null,
      line_no integer not null default 0,
      entered_unit text not null default '',
      factor double precision not null default 1,
      entered_qty double precision not null default 0,
      base_delta double precision not null default 0,
      before_qty double precision not null default 0,
      after_qty double precision not null default 0,
      before_value double precision not null default 0,
      after_value double precision not null default 0,
      qty_cost double precision not null default 0,
      value_residual double precision not null default 0,
      unit_cost_entered double precision not null default 0,
      account_code text not null default '',
      line_memo text not null default '',
      job_id text not null default ''
    )`,
  "create index if not exists inventory_adjustment_lines_doc_idx on inventory_adjustment_lines (adjustment_id)",
  `create table if not exists stock_value_events (
      id text primary key,
      item_id text not null,
      adjustment_id text not null,
      line_id text not null,
      event_date text not null,
      amount double precision not null,
      before_value double precision not null,
      after_value double precision not null,
      method text not null default '',
      created_at timestamptz default now()
    )`,
  "create index if not exists stock_value_events_item_idx on stock_value_events (item_id, event_date)",
  "create index if not exists stock_value_events_doc_idx on stock_value_events (adjustment_id)",
];

/** Tax engine detail rows (Phase 0). Informational: no report or journal reads them yet. */
const taxEngineStatements = [
  `create table if not exists document_tax (
      id text primary key,
      doc_type text not null,
      doc_id text not null,
      line_id text,
      component text not null default '',
      direction text not null default 'OUTPUT',
      rate double precision,
      taxable double precision not null default 0,
      amount double precision not null default 0,
      kind text not null default '',
      recoverable boolean not null default true,
      jurisdiction text,
      rule_id text,
      pack_version text not null default '',
      created_at timestamptz default now()
    )`,
  "create index if not exists document_tax_doc_idx on document_tax (doc_type, doc_id)",
];

export const FEATURE_TABLES = [
  "manufacturing_boms", "manufacturing_bom_lines", "manufacturing_operations", "manufacturing_operation_lines",
  "cheque_writer_settings",
  "expense_entry_groups", "expense_entry_requests", "expense_entry_preferences",
  "save_requests",
  "year_end_config", "year_end_guard", "year_end_periods", "year_end_runs", "year_end_legacy",
  "dashboard_preferences",
  "user_preferences",
  "dashboard_reminders",
  "dashboard_reminder_events",
  "dashboard_alert_receipts",
  "dashboard_vat_submissions",
  "tax_return_settlements",
  "tax_return_payments",
  "tax_return_adjustments",
  "cloud_backup_log",
  "party_balance_fixes",
  "party_import_batches",
  "tally_maps",
  "tally_imports",
  "tally_import_vouchers",
  "cwv_maps",
  "cwv_imports",
  "cwv_import_rows",
  "quickbooks_imported_docs",
  "cwv_line_units",
  "asset_dep_conversions",
  "stock_layers",
  "stock_alloc",
  "stock_shortages",
  "stock_shortage_settles",
  "developer_actions",
  "bulk_edit_runs",
  "price_lists",
  "price_list_items",
  "repeat_invoices",
  "repeat_invoice_runs",
  "payment_reminders",
  "employee_leaves",
  "staff_provisions",
  "employee_settlements",
  "employee_settlement_recoveries",
  "bank_recons",
  "bank_lines",
  "bank_ticks",
  "bank_rules",
  "petty_cash_people",
  "petty_cash_entries",
  "petty_cash_posts",
  "petty_cash_controls",
  "coh_send_log",
  "document_creators",
  "gst_doc_extra",
  "einvoice_inbox",
  "inventory_adjustments",
  "inventory_adjustment_lines",
  "stock_value_events",
  "document_tax",
  "credit_note_items",
];

/**
 * @typedef {{ query: (text: string, params?: unknown[]) => Promise<unknown> }} SqlRunner
 */

/**
 * @param {SqlRunner} sql
 * @param {string[]} statements
 */
async function runStatements(sql, statements) {
  if (!sql || typeof sql.query !== "function") {
    throw new Error("The company books connection is not available.");
  }
  for (const statement of statements) {
    await sql.query(statement);
  }
}

/** @param {SqlRunner} sql */
export async function ensureTallyTables(sql) {
  await runStatements(sql, tallyStatements);
}

/** @param {SqlRunner} sql */
export async function ensureCwvTables(sql) {
  // Books from before the CWV importer rename keep their imported rows: old tables are renamed, never copied or dropped.
  await renameLegacyImporterTables(sql);
  await runStatements(sql, cwvStatements);
}

/** @param {SqlRunner} sql */
export async function ensureStockFeatureTables(sql) {
  await runStatements(sql, stockStatements);
}

/** @param {SqlRunner} sql */
export async function ensureTaxEngineTables(sql) {
  await runStatements(sql, taxEngineStatements);
}

export const taxReturnHistoryStatements = [
  "alter table tax_return_settlements add column if not exists voided_at timestamptz",
  "alter table tax_return_settlements add column if not exists filed_net double precision",
  "alter table tax_return_settlements add column if not exists record_origin text not null default 'POSTED'",
  "alter table tax_return_settlements add column if not exists request_key text",
  "alter table tax_return_settlements add column if not exists revision integer not null default 1",
  "alter table tax_return_payments add column if not exists voided_at timestamptz",
  "alter table tax_return_payments add column if not exists record_origin text not null default 'POSTED'",
  "alter table tax_return_payments add column if not exists request_key text",
  "alter table tax_return_payments add column if not exists revision integer not null default 1",
  "alter table tax_return_payments add column if not exists is_refund boolean not null default false",
  "create table if not exists tax_return_adjustments (\n id text primary key, settlement_id text not null references tax_return_settlements(id),\n kind text not null, amount double precision not null, account_code text not null,\n authority_code text not null, posting_date date not null, reference text not null,\n reason text not null, journal_id text not null unique references vouchers(id),\n voided_at timestamptz, revision integer not null default 1,\n created_by text not null, created_at timestamptz not null default now()\n)"
];

export const taxReturnStatements = [
  "create table if not exists tax_return_settlements (\n  id text primary key, regime text not null, from_date date not null, to_date date not null,\n  posting_date date not null, reference text not null, output_amount double precision not null,\n  input_amount double precision not null, net_amount double precision not null,\n  output_code text not null, input_code text not null, authority_code text not null,\n  journal_id text unique references vouchers(id), snapshot text not null,\n  created_by text not null, created_at timestamptz not null default now(),\n  unique (regime, from_date, to_date), check (from_date <= to_date)\n)",
  "create table if not exists tax_return_payments (\n  id text primary key, settlement_id text not null references tax_return_settlements(id),\n  payment_date date not null, amount double precision not null check (amount > 0),\n  account_code text not null, authority_code text not null, reference text not null,\n  journal_id text not null unique references vouchers(id), created_by text not null,\n  created_at timestamptz not null default now(), unique (authority_code, reference)\n)"
];

/** @param {SqlRunner} sql */
export async function ensureTaxReturnTables(sql) {
  await ensureDashboardTaskTables(sql);
  await runStatements(sql, taxReturnStatements);
  await runStatements(sql, taxReturnHistoryStatements);
}

const ready = new WeakMap();

/** The memo key for "schema already prepared": the open books scope of a main-PC request connection, or the connection itself.
 * @param {any} sql */
export function schemaKey(sql) {
  const scope = sql && (typeof sql === "function" || typeof sql === "object") ? sql.__scope : undefined;
  return scope && typeof scope === "object" ? scope : sql;
}

export const dashboardTaskStatements = [
  `create table if not exists dashboard_preferences (id text primary key, value text not null default '{}', updated_at timestamptz not null default now())`,
  `create table if not exists dashboard_reminders (
    id text primary key, owner_id text not null, title text not null, note text not null default '',
    anchor_wall text not null, time_zone text not null, repeat_rule text not null default 'none', due_at timestamptz not null,
    done boolean not null default false, version integer not null default 1, deleted_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`,
  `create index if not exists dashboard_reminders_due_idx on dashboard_reminders (owner_id, done, due_at)`,
  `create table if not exists dashboard_reminder_events (
    id text primary key, reminder_id text not null references dashboard_reminders(id), owner_id text not null,
    due_at timestamptz not null, completed_at timestamptz not null default now(), unique (reminder_id, due_at))`,
  `create table if not exists dashboard_alert_receipts (id text primary key, owner_id text not null, received_at timestamptz not null default now())`,
  `create table if not exists dashboard_vat_submissions (
    period_key text primary key, from_date date not null, to_date date not null, submitted_at timestamptz not null,
    submitted_by text not null, reference text not null default '', net_amount double precision not null, revoked_at timestamptz)`,
];

/** @param {SqlRunner} sql */
export async function ensureDashboardTaskTables(sql) {
  await runStatements(sql, dashboardTaskStatements);
}

/** Idempotent feature schema for the sql connection already holding the company books. */
/** @param {SqlRunner} sql */
export async function ensurePartyBalanceFixTables(sql) {
  await sql.query("create table if not exists party_balance_fixes (id text primary key, party_type text not null, party_id text not null, action text not null, amount double precision not null, fix_date date, journal_id text, reason text, old_balance double precision, new_balance double precision, created_by text, created_at timestamptz not null default now())");
}

/** Fix 829: party import history (Settings › System Administration › Party import). */
/** @param {SqlRunner} sql */
export async function ensurePartyImportTables(sql) {
  await sql.query("create table if not exists party_import_batches (id text primary key, side text not null, file_name text, counts jsonb, created_ids jsonb, filled jsonb, journal_id text, opening_date date, created_by text, created_at timestamptz not null default now(), undone_at timestamptz, undone_by text)");
}

/** @param {SqlRunner} sql */
export async function ensurePartyDetailTables(sql) {
  await sql.query("alter table customers add column if not exists party_details text");
  await sql.query("alter table suppliers add column if not exists party_details text");
  // Fix 405: tax treatment (nullable; empty = worked out from the tax number and country)
  await sql.query("alter table customers add column if not exists tax_treatment text");
  await sql.query("alter table suppliers add column if not exists tax_treatment text");
  // Fix 406: payment terms and credit limit of a party.
  for (const table of ["customers", "suppliers"]) {
    await sql.query(`alter table ${table} add column if not exists payment_terms_days integer`);
    await sql.query(`alter table ${table} add column if not exists payment_terms_label text`);
    await sql.query(`alter table ${table} add column if not exists credit_limit double precision`);
  }
}

/** Existing post-login fields must also exist before a first-install backup is restored. */
/** @param {SqlRunner} sql */
export async function ensureInitialRestoreSchema(sql) {
  await runStatements(sql, [
    "alter table settings add column if not exists coh_enabled boolean not null default true",
    "alter table settings add column if not exists coh_target_type text not null default 'worksheet'",
    "alter table settings add column if not exists coh_cash_table text not null default ''",
    "alter table settings add column if not exists coh_pdc_table text not null default ''",
    "alter table settings add column if not exists coh_layout text not null default ''",
    "alter table settings add column if not exists coh_options text not null default ''",
    "alter table settings add column if not exists stock_method_at timestamptz",
    "alter table settings add column if not exists stock_method_by text",
    "alter table stock_movements add column if not exists source_type text",
    "alter table stock_movements add column if not exists source_id text",
    "alter table stock_movements add column if not exists cost_amount double precision",
    "alter table settings add column if not exists books_ready_version integer not null default 0",
    // Fix 409 / Fix 481: UAE item line VAT rounding switch (null = off)
    "alter table settings add column if not exists vat_line_rounding boolean",
    "alter table settings add column if not exists incl_vat_rate_2dp boolean",
    "alter table settings add column if not exists paid_stamp_on boolean",
    "alter table accounts add column if not exists report_group text",
    "alter table accounts add column if not exists asset_ref text",
    "alter table accounts add column if not exists fa_qty double precision",
    "alter table accounts add column if not exists fa_rate double precision",
    "alter table accounts add column if not exists fa_asof date",
    "alter table accounts add column if not exists account_kind text",
    "alter table accounts add column if not exists bank_name text",
    "alter table accounts add column if not exists bank_no text",
    "alter table accounts add column if not exists bank_iban text",
    "alter table accounts add column if not exists bank_swift text",
    "alter table suppliers add column if not exists city text",
    "alter table suppliers add column if not exists mobile text",
    "alter table suppliers add column if not exists place_of_supply_id text",
    "alter table invoices add column if not exists po_no text",
    "alter table settings add column if not exists hi_sec_pin text",
    "alter table settings add column if not exists stock_valuation_method text",
    "alter table settings add column if not exists ui_calc_enabled boolean not null default false",
    "alter table settings add column if not exists ui_calc_size text not null default 'medium'",
    "alter table settings add column if not exists invoice_table_header_text text not null default '#f4fffe'",
    "alter table settings add column if not exists cheque_layout_rev text not null default ''",
    "create table if not exists cloud_backup_log (id text primary key, local_backup_id text not null, drive_file_id text not null default '', size_bytes double precision not null default 0, status text not null default '', uploaded_at timestamptz, retry_count integer not null default 0, error_message text not null default '')"
  ]);
}

/** @param {SqlRunner} sql */
export async function ensureFeatureTables(sql) {
  // Backup speed fix: the main PC gives every books request its own short connection object, so keying the
  // "already prepared" memo on that object re-ran every create/alter/trigger statement on every backup. Since Fix 222
  // each of those statements is a flushed commit, so a backup took minutes on a Windows disk. The connection carries
  // the books scope of the open company (a new scope after a company switch, restore, reset or clear), so the schema
  // is prepared once per open books and again whenever the books change underneath.
  const key = schemaKey(sql);
  let pending = ready.get(key);
  if (!pending) {
    pending = (async () => {
      await sql.query("create table if not exists cheque_writer_settings (id text primary key, config text not null)");
      // Fix 689 (migration 0142): per-user preferences
      await sql.query("create table if not exists user_preferences (staff_id text primary key, prefs text not null default '{}', updated_at timestamptz not null default now())");
      await sql.query("alter table settings add column if not exists admin_locked_edit_enabled boolean not null default false");
      await sql.query("alter table settings add column if not exists admin_journal_edit_enabled boolean default true");
      await sql.query("alter table settings add column if not exists backup_encryption_enabled boolean not null default true");
      await sql.query("alter table settings add column if not exists backup_own_key text"); // CE Fix 16
      await ensureManufacturingTables(sql);
      await ensureTallyTables(sql);
      await ensureCwvTables(sql);
      await ensureStockFeatureTables(sql);
      await ensureTaxEngineTables(sql);
      await ensureTaxReturnTables(sql);
      await ensurePartyDetailTables(sql);
      await ensurePartyBalanceFixTables(sql);
      await ensurePartyImportTables(sql);
      await ensureInitialRestoreSchema(sql);
      await sql.query(`create table if not exists credit_note_items (
        id text primary key,
        credit_note_id text not null references credit_notes(id) on delete cascade,
        invoice_item_id text, item_id text, description text not null, extra_desc text,
        quantity double precision not null default 0, unit_price double precision not null default 0,
        amount double precision not null default 0, vat_amount double precision not null default 0,
        sort_order integer not null default 0
      )`);
      await sql.query("create index if not exists credit_note_items_note_idx on credit_note_items (credit_note_id)");
      await sql.query("create table if not exists expense_entry_groups (\n  id text primary key,\n  name text not null,\n  items text not null default '[]',\n  remember_amounts boolean not null default false,\n  updated_by text not null,\n  updated_at timestamptz not null default now()\n)");
      await sql.query("create unique index if not exists expense_entry_groups_name_idx on expense_entry_groups (lower(trim(name)))");
      await sql.query("create table if not exists expense_entry_requests (\n  id text primary key,\n  user_id text not null,\n  fingerprint text not null,\n  journal_id text not null references vouchers(id),\n  created_at timestamptz not null default now()\n)");
      await sql.query("create table if not exists expense_entry_preferences (user_id text primary key, cash_account text not null default '', updated_at timestamptz not null default now())");
      await sql.query("alter table expense_entry_requests add column if not exists coh_exports jsonb");
      await sql.query(`create table if not exists save_requests (
        request_id text primary key,
        session_id text not null default '',
        user_id text not null,
        kind text not null,
        doc_id text not null default '',
        state text not null default 'pending',
        atomic boolean not null default true,
        created_at timestamptz not null default now(),
        result jsonb
      )`);
      await sql.query("create index if not exists save_requests_created_idx on save_requests (created_at)");
      await sql.query("alter table settings add column if not exists bill_scan_templates text not null default '[]'");
      await runStatements(sql, SAVE_REQUEST_STATEMENTS);
      await ensureYearEndTables(sql);
    })().catch((err) => {
      ready.delete(key);
      throw err;
    });
    ready.set(key, pending);
  }
  await pending;
}


