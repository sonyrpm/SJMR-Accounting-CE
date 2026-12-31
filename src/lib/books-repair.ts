import { ensureManufacturingTables } from "../../desktop/manufacturing-schema.mjs";
import { SEEDED_ACCOUNT_RENAMES, seededAccountRename } from "@/lib/account-labels";
import type { Sql } from "@/lib/db";
import { asNum } from "@/lib/app-db";
import { PARTY_TERMS_COLUMNS } from "@/lib/payment-terms-schema";
import { chooseNextSequence, widthFor } from "@/lib/doc-sequence";
import { adcbChequeFields, parseChequeFields, standardCrossingField } from "@/lib/cheque-print";
import { ensureItemCatalog } from "@/lib/item-catalog-seed";
import { ensureTaxRates } from "@/lib/tax-schema";
import { ensurePlaces } from "@/lib/places-schema";
import { ensurePosBarcode } from "@/lib/pos-schema";
import { tagSourceDocumentPartyLines } from "@/lib/party-attribution";

export { tagSourceDocumentPartyLines };

async function tryExec(sql: Sql, text: string) {
  try {
    await sql.query(text);
  } catch {
    /* older books / already applied */
  }
}

export async function ensureLedgerSchema(sql: Sql) {
  await tryExec(sql, "alter table settings add column if not exists admin_journal_edit_enabled boolean default true");
  await tryExec(sql, "alter table invoices add column if not exists payment_method text not null default 'CREDIT'");
  await tryExec(sql, "alter table invoices add column if not exists vat_kind text not null default 'STANDARD'");
  await tryExec(sql, "alter table invoices add column if not exists credit_amount double precision not null default 0");
  await tryExec(sql, "alter table invoices add column if not exists cash_account text");
  await tryExec(sql, "alter table invoices add column if not exists paid_now_receipt_id text");
  await tryExec(sql, "create index if not exists receipts_invoice_idx on receipts (invoice_id)");
  await tryExec(sql, "create index if not exists vendor_payments_purchase_idx on vendor_payments (purchase_id)");
  await tryExec(sql, "alter table invoices add column if not exists po_no text");
  await tryExec(sql, "alter table invoices add column if not exists proforma_id text");
  await tryExec(sql, "alter table invoices add column if not exists quotation_id text");
  await tryExec(sql, "alter table purchases add column if not exists payment_method text not null default 'CREDIT'");
  await tryExec(sql, "alter table purchases add column if not exists vat_kind text not null default 'STANDARD'");
  await tryExec(sql, "alter table purchases add column if not exists debit_amount double precision not null default 0");
  await tryExec(sql, "alter table purchases add column if not exists charge_type text not null default 'STOCK'");
  await tryExec(sql, "alter table purchases add column if not exists cash_account text");
  await tryExec(sql, "alter table purchases add column if not exists purchase_order_id text");
  await tryExec(sql, "alter table proformas add column if not exists quotation_id text");
  await tryExec(sql, "alter table settings add column if not exists debit_note_prefix text not null default 'DN/'");
  await tryExec(sql, "alter table settings add column if not exists next_debit_note_no integer not null default 1");
  await tryExec(sql, "alter table settings add column if not exists ledger_version integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists schema_stamp text");
  await tryExec(sql, "alter table settings add column if not exists company_short_name text");
  await tryExec(sql, "alter table settings add column if not exists invoice_title_size text not null default 'large'");
  await tryExec(sql, "alter table settings add column if not exists invoice_pdf_folder text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists software_logo_url text");
  await tryExec(sql, "alter table settings add column if not exists software_icon_url text");
  await tryExec(sql, "alter table settings add column if not exists pdf_root_folder text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists negative_stock_warn boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists negative_stock_block boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists price_memory_enabled boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists module_flags text not null default '{}'");
  await tryExec(sql, "alter table settings add column if not exists export_admin_flags text not null default '{}'");
  await tryExec(sql, "alter table settings add column if not exists ui_new_window_browser boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists ui_new_window_electron boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists ui_scroll_browser boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists ui_scroll_electron boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists ui_hscroll_browser boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists ui_hscroll_electron boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists stamp_size_pt integer not null default 68");
  await tryExec(sql, "alter table settings add column if not exists signature_size_pt integer not null default 40");
  await tryExec(sql, "alter table settings add column if not exists stamp_offset_pt integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists signature_offset_pt integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists stamp_offset_y_pt integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists signature_offset_y_pt integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists job_work_enabled boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists job_settings text not null default '{}'");
  await tryExec(sql, "alter table jobs add column if not exists income_account text");
  await tryExec(sql, "alter table invoice_items add column if not exists job_id text");
  await tryExec(sql, "alter table invoice_items add column if not exists income_account text");
  await tryExec(sql, "alter table invoice_items add column if not exists income_source text");
  await tryExec(sql, "alter table accounts add column if not exists pnl_group text");
  await tryExec(sql, "alter table purchase_items add column if not exists job_id text");
  await tryExec(sql, "alter table voucher_lines add column if not exists job_id text");
  await tryExec(sql, "alter table credit_notes add column if not exists job_id text");
  await tryExec(sql, "alter table debit_notes add column if not exists job_id text");
  await tryExec(
    sql,
    `create table if not exists jobs (
      id text primary key,
      company_id text not null default 'company',
      job_no text not null,
      name text not null,
      customer_id text,
      status text not null default 'Active',
      estimated_value double precision not null default 0,
      contract_value double precision not null default 0,
      description text,
      start_date date,
      billing_method text not null default 'both',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
  );
  await tryExec(sql, "create unique index if not exists jobs_no_company_uidx on jobs (company_id, job_no)");
  await tryExec(
    sql,
    `create table if not exists job_retired_nos (
      company_id text not null,
      job_no text not null,
      retired_at timestamptz not null default now(),
      primary key (company_id, job_no)
    )`,
  );
  await tryExec(
    sql,
    `create table if not exists job_variations (
      id text primary key, company_id text not null default 'company', job_id text not null,
      variation_date date not null default current_date, amount double precision not null default 0,
      notes text, created_at timestamptz not null default now()
    )`,
  );
  await tryExec(
    sql,
    `create table if not exists job_billing (
      id text primary key, company_id text not null default 'company', job_id text not null,
      invoice_id text, credit_note_id text, billing_percentage double precision not null default 0,
      billing_amount double precision not null default 0, billing_date date,
      status text not null default 'posted', sequence_no integer not null default 1,
      created_at timestamptz not null default now()
    )`,
  );
  await tryExec(sql, "create unique index if not exists job_billing_seq_uidx on job_billing (company_id, job_id, sequence_no)");
  await tryExec(sql, "create unique index if not exists job_billing_invoice_uidx on job_billing (company_id, invoice_id) where status = 'posted' and coalesce(credit_note_id, '') = '' and billing_percentage > 0");
  await tryExec(sql, "create unique index if not exists job_billing_credit_uidx on job_billing (company_id, credit_note_id) where status = 'posted' and coalesce(credit_note_id, '') <> ''");
  await tryExec(
    sql,
    `create table if not exists job_hours (
      id text primary key, company_id text not null default 'company', job_id text not null,
      employee_name text, work_date date not null default current_date,
      hours double precision not null default 0, cost_rate double precision not null default 0,
      notes text, created_at timestamptz not null default now()
    )`,
  );
  await tryExec(
    sql,
    `create table if not exists job_billing_archive (
      id text primary key, company_id text not null, job_id text not null,
      invoice_id text, credit_note_id text, billing_percentage double precision not null default 0,
      billing_amount double precision not null default 0, billing_date date, status text not null,
      sequence_no integer not null default 1, created_at timestamptz,
      archived_at timestamptz not null default now(), reason text not null default ''
    )`,
  );
  await tryExec(sql, "alter table jobs add column if not exists archived_at timestamptz");
  await tryExec(sql, "alter table settings add column if not exists ui_save_delay_sec integer not null default 10");
  await tryExec(sql, "alter table settings add column if not exists wa_user_enabled boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_show_log boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_invoice boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_receipt boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_proforma boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_credit_note boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_customer boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists invoice_header_override boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists invoice_header_pt integer not null default 10");
  await tryExec(sql, "alter table settings add column if not exists invoice_header_pad integer not null default 4");
  await tryExec(sql, "alter table settings add column if not exists ui_calc_enabled boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists ui_calc_size text not null default 'medium'");
  await tryExec(sql, "alter table settings add column if not exists ui_calc_mode text not null default 'basic'");
  await tryExec(sql, "alter table settings add column if not exists wa_btn_send_me boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists dashboard_default_layout text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists dashboard_super_layout text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists dashboard_migrated boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists allow_voucher_number_skip boolean default false");
  await tryExec(sql, "alter table settings add column if not exists voucher_number_skips jsonb");
  await tryExec(sql, "alter table settings add column if not exists doc_number_widths text not null default '{}'");
  await tryExec(sql, "alter table settings add column if not exists doc_number_starts text not null default '{}'");
  await tryExec(sql, "alter table staff_users add column if not exists dashboard_layout text not null default ''");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists tpl_internal_copy text not null default ''");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists internal_pdf_only boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists copy_proforma boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists fetch_inbox boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists preview_send boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists preview_internal boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists preview_default_number text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists petty_cash_account text not null default ''");
  await tryExec(sql, "alter table petty_cash_entries add column if not exists purchase_id text");
  await tryExec(sql, "alter table petty_cash_entries add column if not exists bill_pending boolean default false");
  await tryExec(sql, "alter table petty_cash_entries add column if not exists payment_id text");
  await tryExec(sql, "alter table petty_cash_entries add column if not exists receipt_file text");
  await tryExec(sql, "alter table petty_cash_entries add column if not exists excluded_reason text");
  await tryExec(sql, "create unique index if not exists petty_cash_purchase_idx on petty_cash_entries(purchase_id)");
  await tryExec(sql, "create unique index if not exists petty_cash_payment_idx on petty_cash_entries(payment_id)");
  await tryExec(sql, "alter table petty_cash_people add column if not exists float_limit numeric(18,3)");
  await tryExec(sql, "alter table petty_cash_people add column if not exists opening_voucher text");
  await tryExec(sql, "create table if not exists petty_cash_controls (id text primary key, value text not null)");
  await tryExec(sql, "create table if not exists party_import_batches (id text primary key, side text not null, file_name text, counts jsonb, created_ids jsonb, filled jsonb, journal_id text, opening_date date, created_by text, created_at timestamptz not null default now(), undone_at timestamptz, undone_by text)");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists customer_pdf_only boolean not null default false");
  await tryExec(sql, "alter table whatsapp_settings add column if not exists tpl_pdf_filename text");
  await tryExec(sql, "alter table whatsapp_messages add column if not exists pdf_filename text");
  await tryExec(
    sql,
    `create table if not exists cloud_backup_log (
      id text primary key,
      local_backup_id text not null,
      drive_file_id text not null default '',
      size_bytes double precision not null default 0,
      status text not null default '',
      uploaded_at timestamptz,
      retry_count integer not null default 0,
      error_message text not null default ''
    )`,
  );
  await tryExec(sql, "alter table settings add column if not exists auto_journal_reversal boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists invoice_table_header_color text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_table_header_text text not null default '#f4fffe'");
  await tryExec(sql, "alter table suppliers add column if not exists city text");
  await tryExec(sql, "alter table suppliers add column if not exists mobile text");
  await tryExec(sql, "alter table suppliers add column if not exists phone2 text");
  await tryExec(sql, "alter table settings add column if not exists quotation_prefix text not null default 'QT-'");
  await tryExec(sql, "alter table settings add column if not exists next_quotation_no integer not null default 1");
  await tryExec(sql, "alter table settings add column if not exists lan_enabled boolean not null default true");
  await tryExec(sql, "alter table stock_movements add column if not exists unit_cost double precision not null default 0");
  await tryExec(sql, "alter table voucher_lines add column if not exists party_type text");
  await tryExec(sql, "alter table voucher_lines add column if not exists party_id text");
  await tryExec(sql, "alter table voucher_lines add column if not exists party_name text");
  await tryExec(sql, "alter table debit_notes add column if not exists charge_type text not null default 'STOCK'");
  await tryExec(sql, "update settings set invoice_design = 'tally' where id = 'company' and coalesce(invoice_design,'') = ''");  // Fix 116: 'classic' now reads as Trade Compact (see asLayout)
  await tryExec(
    sql,
    `create table if not exists debit_notes (
      id text primary key,
      debit_note_no text not null unique,
      debit_date date not null default current_date,
      supplier_id text not null,
      purchase_id text,
      amount double precision not null default 0,
      vat_amount double precision not null default 0,
      reason text,
      notes text,
      charge_type text not null default 'STOCK',
      created_at timestamptz not null default now()
    )`,
  );
  await tryExec(
    sql,
    `create table if not exists quotations (
      id text primary key,
      quotation_no text not null unique,
      quotation_date date not null default current_date,
      valid_until date,
      customer_id text not null,
      terms text not null default 'AS AGREED',
      sales_person text,
      subtotal double precision not null default 0,
      discount double precision not null default 0,
      vat_amount double precision not null default 0,
      total_amount double precision not null default 0,
      status text not null default 'DRAFT',
      notes text,
      converted_to_proforma_id text,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
  );
  await tryExec(
    sql,
    `create table if not exists quotation_items (
      id text primary key,
      quotation_id text not null references quotations(id) on delete cascade,
      item_id text,
      description text not null,
      extra_desc text,
      quantity double precision not null default 0,
      unit_price double precision not null default 0,
      amount double precision not null default 0,
      vat_amount double precision not null default 0,
      sort_order integer not null default 0
    )`,
  );
  await tryExec(sql, "create unique index if not exists invoices_proforma_id_uidx on invoices (proforma_id) where proforma_id is not null");
  await tryExec(sql, "alter table quotations add column if not exists converted_to_invoice_id text"); // Fix 854
  await tryExec(sql, "create unique index if not exists proformas_quotation_id_uidx on proformas (quotation_id) where quotation_id is not null");
  await tryExec(sql, "create unique index if not exists purchases_po_id_uidx on purchases (purchase_order_id) where purchase_order_id is not null");
  await tryExec(sql, "create unique index if not exists delivery_notes_invoice_id_uidx on delivery_notes (invoice_id) where invoice_id is not null");
  await tryExec(sql, "alter table vouchers add column if not exists reversal_of text");
  await tryExec(sql, "alter table vouchers add column if not exists reversed_by text");
  await tryExec(sql, "create index if not exists vouchers_reversal_of_idx on vouchers (reversal_of)");
  await tryExec(sql, "create index if not exists vouchers_reversed_by_idx on vouchers (reversed_by)");
  await tryExec(sql, "alter table staff_users add column if not exists must_change_password boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists hi_sec_pin text");
  await tryExec(sql, "create unique index if not exists vouchers_entry_no_uidx on vouchers (entry_no)");
  await tryExec(sql, "create unique index if not exists invoices_invoice_no_uidx on invoices (invoice_no)");
  await tryExec(sql, "alter table receipts drop constraint if exists receipts_receipt_no_key");
  await tryExec(sql, "drop index if exists receipts_receipt_no_key");
  await tryExec(sql, "drop index if exists receipts_receipt_no_uidx");
  await tryExec(
    sql,
    "create unique index if not exists receipts_receipt_no_noncash_uidx on receipts (receipt_no) where lower(btrim(receipt_no)) <> 'cash'",
  );
  await tryExec(sql, "create unique index if not exists credit_notes_no_uidx on credit_notes (credit_note_no)");
  await tryExec(sql, "create unique index if not exists purchases_purchase_no_uidx on purchases (purchase_no)");
  await tryExec(sql, "alter table vendor_payments drop constraint if exists vendor_payments_payment_no_key");
  await tryExec(sql, "alter table vendor_payments drop constraint if exists vendor_payments_no_key");
  await tryExec(sql, "drop index if exists vendor_payments_payment_no_key");
  await tryExec(sql, "drop index if exists vendor_payments_no_key");
  await tryExec(sql, "drop index if exists vendor_payments_no_uidx");
  await tryExec(
    sql,
    "create unique index if not exists vendor_payments_no_noncash_uidx on vendor_payments (payment_no) where lower(btrim(payment_no)) <> 'cash'",
  );
  await tryExec(sql, "create unique index if not exists debit_notes_no_uidx on debit_notes (debit_note_no)");
  await tryExec(sql, "alter table invoices add column if not exists journal_id text");
  await tryExec(sql, "alter table receipts add column if not exists journal_id text");
  await tryExec(sql, "alter table credit_notes add column if not exists journal_id text");
  await tryExec(sql, "alter table purchases add column if not exists journal_id text");
  await tryExec(
    sql,
    `create table if not exists receipt_allocations (
      id text primary key,
      receipt_id text not null,
      invoice_id text not null,
      amount double precision not null default 0
    )`,
  );
  await tryExec(sql, "create index if not exists receipt_alloc_receipt_idx on receipt_allocations (receipt_id)");
  await tryExec(
    sql,
    `create table if not exists vendor_payment_allocations (
      id text primary key,
      payment_id text not null,
      purchase_id text not null,
      amount double precision not null default 0
    )`,
  );
  await tryExec(sql, "create index if not exists vp_alloc_payment_idx on vendor_payment_allocations (payment_id)");
  await tryExec(sql, "create index if not exists invoice_items_item_idx on invoice_items (item_id)");
  await tryExec(sql, "create index if not exists purchase_items_item_idx on purchase_items (item_id)");
  await tryExec(sql, "alter table vendor_payments add column if not exists journal_id text");
  await tryExec(sql, "alter table debit_notes add column if not exists journal_id text");
  await tryExec(sql, "alter table vouchers add column if not exists status text");
  await tryExec(sql, "alter table vouchers add column if not exists journal_kind text");
  await tryExec(sql, "alter table vouchers add column if not exists version integer");
  await tryExec(sql, "alter table vouchers add column if not exists replacement_of text");
  await tryExec(sql, "alter table vouchers add column if not exists replaced_by text");
  await tryExec(sql, "alter table vouchers add column if not exists reversal_reason text");
  await tryExec(sql, "alter table items add column if not exists item_kind text not null default 'INVENTORY'");
  await tryExec(sql, "alter table items add column if not exists expense_account text");
  await tryExec(sql, "update items set item_kind = 'SERVICE' where coalesce(is_service, false) = true and coalesce(item_kind,'') in ('', 'INVENTORY')");
  await tryExec(sql, "alter table vendor_payments add column if not exists cheque_date date");
  await tryExec(sql, "alter table receipts add column if not exists description text");
  await tryExec(sql, "alter table vendor_payments add column if not exists description text");
  await tryExec(sql, "alter table receipts add column if not exists print_balances jsonb");
  await tryExec(sql, "alter table vendor_payments add column if not exists print_balances jsonb");
  await tryExec(sql, "alter table settings add column if not exists sales_discount_enable boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists auto_download_pdf boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists show_tally2_total_row boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists coh_xlsx_path text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists coh_cash_sheet text not null default 'Cash & Bank'");
  await tryExec(sql, "alter table settings add column if not exists coh_pdc_sheet text not null default 'PDC'");
  await tryExec(sql, "alter table settings add column if not exists backup_folder text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists backup_own_key text"); // CE Fix 16
  await tryExec(sql, "alter table settings add column if not exists last_login_backup_date text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists hide_delete_buttons boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists tally_admin_enabled boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists invoice_below_paid text not null default 'BLOCK'");
  await tryExec(sql, "alter table invoices add column if not exists excess_credit double precision");
  await tryExec(sql, "alter table settings add column if not exists website text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_layout_profiles text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_custom_css text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_custom_layouts text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_custom_active text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_design_tools text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_design_presets text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists invoice_doc_layouts text not null default ''");
  // Fix 742 (migration 0144): the company's report design.
  await tryExec(sql, "alter table settings add column if not exists report_design text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists tax_engine_mode text not null default 'legacy'");
  await tryExec(sql, "alter table settings add column if not exists country_code text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists tax_regime text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists currency_decimals integer not null default 2");
  await tryExec(sql, "alter table settings add column if not exists invoice_decimals integer");
  await tryExec(sql, "alter table settings add column if not exists currency_symbols_on boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists currency_totals_only boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists currency_symbol_scale integer not null default 90");
  await tryExec(sql, "alter table settings add column if not exists smart_party_lists boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists smart_item_lists boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists allow_typed_lines boolean not null default true"); // Fix 467
  await tryExec(sql, "alter table settings add column if not exists sale_customer_row boolean not null default true"); // Fix 855
  // Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity
  await tryExec(sql, "alter table settings add column if not exists price_lists_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists repeat_invoices_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists reminders_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists reminder_first_days integer not null default 3");
  await tryExec(sql, "alter table settings add column if not exists reminder_again_days integer not null default 7");
  await tryExec(sql, "alter table settings add column if not exists reminder_text text not null default ''");
  await tryExec(sql, "alter table settings add column if not exists staff_benefits_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists staff_benefits text not null default ''");
  await tryExec(sql, "alter table customers add column if not exists price_list_id text");
  await tryExec(sql, "alter table customers add column if not exists no_reminders boolean not null default false");
  await tryExec(sql, "alter table employees add column if not exists leave_days numeric(9,2)");
  await tryExec(sql, "alter table employees add column if not exists leave_opening numeric(9,2) not null default 0");
  await tryExec(sql, "alter table employees add column if not exists leave_opening_date date");
  await tryExec(sql, "alter table employees add column if not exists left_date date");
  // Fix 935: bank reconciliation
  await tryExec(sql, "alter table settings add column if not exists bank_recon_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists bank_auto_on boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists bank_auto_days integer not null default 5");
  await tryExec(sql, "alter table settings add column if not exists bank_protect_on boolean not null default true");
  // Fix 934: what happens when an invoice takes a customer above the credit limit
  await tryExec(sql, "alter table settings add column if not exists credit_limit_rule text not null default 'SHOW'");
  await tryExec(sql, "alter table settings add column if not exists credit_overdue_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists credit_overdue_days integer not null default 60");
  await tryExec(sql, "alter table settings add column if not exists credit_count_cheques boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists sale_line_facts boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists einvoice_receive_provider text");
  await tryExec(sql, "alter table settings add column if not exists einvoice_receive boolean not null default false"); // Fix 468
  await tryExec(sql, "alter table settings add column if not exists einvoice_inbox_since text"); // Fix 468
  await tryExec(sql, "alter table settings add column if not exists user_signatures boolean not null default false");
  await tryExec(sql, "alter table staff_users add column if not exists signature_file text");
  await tryExec(sql, "alter table staff_users add column if not exists signature_size_pt integer");
  await tryExec(sql, "alter table staff_users add column if not exists signature_offset_pt integer");
  await tryExec(sql, "alter table staff_users add column if not exists signature_offset_y_pt integer");
  await tryExec(sql, "alter table settings add column if not exists small_balance_settle boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists small_balance_limit double precision not null default 0.05");
  await tryExec(sql, "alter table settings add column if not exists einvoice_enabled boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists trade_license_no text");
  await tryExec(sql, "alter table settings add column if not exists trade_license_type text");
  await tryExec(sql, "alter table settings add column if not exists trade_license_authority text");
  await tryExec(sql, "alter table settings add column if not exists einvoice_iban text");
  // Fix 629: e-invoicing scope (business / consumer customers), exemption reason, archive of the sent XML
  await tryExec(sql, "alter table customers add column if not exists buyer_type text");
  await tryExec(sql, "alter table settings add column if not exists einvoice_exempt_reason text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_reason_code text"); // Fix 630
  await tryExec(sql, "alter table settings add column if not exists general_tax text"); // Fix 639
  await tryExec(sql, "alter table settings add column if not exists general_arabic boolean not null default false"); // Fix 645
  await tryExec(sql, "alter table purchases add column if not exists itc_recover_pct numeric"); // Fix 645
  for (const t of ["invoices", "purchases", "proformas", "quotations"]) await tryExec(sql, `alter table ${t} add column if not exists gen_extra_tax text`); // Fix 647
  await tryExec(sql, "alter table settings add column if not exists general_tax_draft text"); // Fix 649
  // Fix 956: tax-free customers, the certificate kept on the invoice, the levies a note took back
  for (const c of ["tax_free boolean not null default false", "tax_free_cert text", "tax_free_until date"]) await tryExec(sql, `alter table customers add column if not exists ${c}`);
  await tryExec(sql, "alter table invoices add column if not exists tax_free_note text");
  for (const t of ["credit_notes", "debit_notes"]) await tryExec(sql, `alter table ${t} add column if not exists gen_extra_tax text`);
  for (const t of ["items", "customers", "suppliers"]) await tryExec(sql, `alter table ${t} add column if not exists default_tax_rate_id text`); // Fix 650
  // Fix 957: tax kept back (withholding tax) on receipts and vendor payments
  for (const t of ["receipts", "vendor_payments"]) for (const c of ["wht_amount numeric not null default 0", "wht_lines text", "wht_certs text"]) await tryExec(sql, `alter table ${t} add column if not exists ${c}`);
  for (const t of ["invoice_items", "purchase_items", "proforma_items", "quotation_items"]) await tryExec(sql, `alter table ${t} add column if not exists tax_note text`); // Fix 650
  await tryExec(sql, "alter table settings add column if not exists general_print text"); // Fix 651
  for (const t of ["invoices", "credit_notes"]) await tryExec(sql, `alter table ${t} add column if not exists issue_snapshot text`); // Fix 651
  for (const col of ["code text", "label text", "category text", "scope text", "authority text", "exempt_reason text", "valid_from date", "valid_to date"]) await tryExec(sql, `alter table tax_rates add column if not exists ${col}`); // Fix 646
  for (const table of ["invoices", "credit_notes"]) {
    await tryExec(sql, `alter table ${table} add column if not exists einvoice_archive_xml text`);
    await tryExec(sql, `alter table ${table} add column if not exists einvoice_archived_at timestamptz`);
  }
  await tryExec(sql, "alter table settings add column if not exists einvoice_free_plan boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists einvoice_auto_lock boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists quotation_reference_on boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists gst_einvoice_applicable boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists gst_hsn_min_digits integer not null default 0");
  await tryExec(sql, "alter table settings add column if not exists gst_doc_extras boolean not null default true");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_sent_at timestamptz");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_sent_by text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_uuid text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_sent_at timestamptz");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_sent_by text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_uuid text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_provider text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_env text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_entry_id text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_status text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_tax_status text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_status_at timestamptz");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_message text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_request_no text"); // Fix 486 (migration 0124)
  await tryExec(sql, "alter table invoices add column if not exists einvoice_request_xml text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_request_key text");
  await tryExec(sql, "alter table invoices add column if not exists einvoice_request_uuid text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_provider text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_env text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_entry_id text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_status text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_tax_status text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_status_at timestamptz");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_message text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_request_no text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_request_xml text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_request_key text");
  await tryExec(sql, "alter table credit_notes add column if not exists einvoice_request_uuid text");
  await tryExec(sql, "alter table invoice_items add column if not exists unit_price_incl double precision"); // Fix 487 (migration 0125)
  await tryExec(sql, "alter table proforma_items add column if not exists unit_price_incl double precision");
  await tryExec(sql, "alter table quotation_items add column if not exists unit_price_incl double precision");
  await tryExec(sql, "alter table invoices add column if not exists discount_incl double precision");
  await tryExec(sql, "alter table proformas add column if not exists discount_incl double precision");
  await tryExec(sql, "alter table quotations add column if not exists discount_incl double precision");
  await tryExec(sql, "alter table settings add column if not exists state_code text");
  await tryExec(sql, "alter table settings add column if not exists legal_name text");
  await tryExec(sql, "alter table settings add column if not exists city text");
  await tryExec(sql, "alter table settings add column if not exists pincode text");
  await tryExec(sql, "alter table customers add column if not exists city text");
  await tryExec(sql, "alter table customers add column if not exists pincode text");
  await tryExec(sql, "alter table customers add column if not exists tax_treatment text");
  await tryExec(sql, "alter table suppliers add column if not exists tax_treatment text");
  // Fix 406 (migration 0113): payment terms, credit limit, due dates.
  for (const statement of PARTY_TERMS_COLUMNS) await tryExec(sql, statement);
  await tryExec(sql, "alter table items add column if not exists hsn_code text");
  await tryExec(sql, "alter table purchases add column if not exists itc_blocked boolean");
  await tryExec(sql, "alter table invoices add column if not exists supply_type text");
  await tryExec(sql, "alter table settings add column if not exists gst_export_enabled boolean");
  // Fix 409 / Fix 481 (migration 0114): UAE item line VAT rounding switch; null = off.
  await tryExec(sql, "alter table settings add column if not exists vat_line_rounding boolean");
  await tryExec(sql, "alter table settings add column if not exists incl_vat_rate_2dp boolean");
  await tryExec(sql, "alter table settings add column if not exists paid_stamp_on boolean");
  // Fix 666 (migration 0138): the company's own COH Excel layout.
  // Fix 766 (migration 0145): simple receipt tick on a receipt and the customer's remembered choice.
  await tryExec(sql, "alter table receipts add column if not exists simple_receipt boolean not null default false");
  await tryExec(sql, "alter table customers add column if not exists simple_receipt boolean not null default false");
  await tryExec(sql, "alter table settings add column if not exists coh_layout text not null default ''");
  // Fix 667 (migration 0139): the company's COH send options (the send log table is made by the feature schema).
  await tryExec(sql, "alter table settings add column if not exists coh_options text not null default ''");
  // Fix 689 (migration 0142): per-user preferences; no row = the company value.
  await tryExec(sql, "create table if not exists user_preferences (staff_id text primary key, prefs text not null default '{}', updated_at timestamptz not null default now())");
  await tryExec(sql, "alter table settings add column if not exists itc_blocked_enabled boolean");
  await tryExec(sql, "alter table settings add column if not exists gst_sez_same_state boolean");
  await tryExec(sql, "alter table settings add column if not exists rc_debit_pair boolean");
  await tryExec(sql, "alter table debit_notes add column if not exists rc_vat_amount double precision");
  await tryExec(sql, "alter table debit_notes add column if not exists rc_recovered_amount double precision"); // Fix 654
  await tryExec(sql, "alter table settings add column if not exists show_import_export boolean not null default true");
  await tryExec(sql, "alter table settings add column if not exists receipt_prefix text not null default 'RV-'");
  await tryExec(sql, "alter table settings add column if not exists receipt_numbering text not null default 'auto'");
  await tryExec(sql, "alter table settings add column if not exists vendor_payment_numbering text not null default 'auto'");
  await tryExec(sql, "alter table settings add column if not exists customer_numbering text not null default 'auto'");
  await tryExec(sql, "alter table settings add column if not exists vendor_numbering text not null default 'auto'");
  await tryExec(sql, "alter table receipts add column if not exists coh_exported_at timestamptz");
  await tryExec(sql, "alter table vendor_payments add column if not exists coh_exported_at timestamptz");
  await tryExec(sql, "alter table expense_entry_requests add column if not exists coh_exports jsonb");
  await tryExec(sql, "alter table settings add column if not exists jv_prefix text not null default 'JV-'");
  await tryExec(sql, "alter table settings add column if not exists next_jv_no integer not null default 1");
  await tryExec(sql, "alter table vouchers add column if not exists jv_no text");
  await tryExec(
    sql,
    `create unique index if not exists vouchers_jv_no_live_uidx
      on vouchers (jv_no)
      where coalesce(jv_no, '') <> ''
        and coalesce(reversal_of, '') = ''
        and coalesce(reversed_by, '') = ''`,
  );
  await backfillManualJvNumbers(sql);
  await tryExec(sql, "alter table settings add column if not exists pdc_alert_days integer not null default 3");
  await tryExec(sql, "alter table receipts add column if not exists pdc_status text not null default ''");
  await tryExec(sql, "alter table receipts add column if not exists pdc_status_at timestamptz");
  await tryExec(sql, "alter table receipts add column if not exists pdc_status_jv_id text");
  await tryExec(sql, "alter table vendor_payments add column if not exists pdc_status text not null default ''");
  await tryExec(sql, "alter table vendor_payments add column if not exists pdc_status_at timestamptz");
  await tryExec(sql, "alter table vendor_payments add column if not exists pdc_status_jv_id text");
  await tryExec(sql, "alter table receipts add column if not exists pdc_offset_code text not null default ''");
  await tryExec(sql, "alter table receipts add column if not exists pdc_open_jv_id text");
  await tryExec(sql, "alter table vendor_payments add column if not exists pdc_offset_code text not null default ''");
  await tryExec(sql, "alter table vendor_payments add column if not exists pdc_open_jv_id text");
  await tryExec(sql, "alter table voucher_lines add column if not exists cheque_no text");
  await tryExec(sql, "alter table voucher_lines add column if not exists cheque_date date");
  await tryExec(sql, "alter table receipts alter column customer_id drop not null");
  await tryExec(sql, "alter table vendor_payments alter column supplier_id drop not null");
  await relabelChequeMethodAsPdc(sql);
  await ensureChequePrintSchema(sql);
  await tryExec(
    sql,
    `create table if not exists developer_errors (
      id text primary key,
      created_at timestamptz not null default now(),
      source text,
      message text,
      detail text
    )`,
  );
  await tryExec(sql, "alter table items add column if not exists category_id text");
  await tryExec(sql, "alter table settings add column if not exists allow_manual_item_code boolean not null default false");
  await tryExec(sql, "alter table invoice_items add column if not exists unit_label text");
  await tryExec(sql, "alter table proforma_items add column if not exists unit_label text");
  await tryExec(sql, "alter table quotation_items add column if not exists unit_label text");
  await tryExec(sql, "alter table quotations add column if not exists layout_mode text");
  await tryExec(sql, "alter table quotations add column if not exists subject text");
  await tryExec(sql, "alter table quotations add column if not exists site_location text");
  await tryExec(sql, "alter table quotations add column if not exists introduction text");
  await tryExec(sql, "alter table quotations add column if not exists scope_notes text");
  await tryExec(sql, "alter table quotations add column if not exists delivery_terms text");
  await tryExec(sql, "alter table quotations add column if not exists warranty_terms text");
  await tryExec(sql, "alter table quotations add column if not exists exclusions text");
  await tryExec(sql, "alter table quotations add column if not exists additional_terms text");
  await tryExec(sql, "alter table quotations add column if not exists pdf_letterhead boolean");
  await tryExec(sql, "alter table quotations add column if not exists tax_summary jsonb");
  await tryExec(sql, "alter table quotations add column if not exists ro_data jsonb");
  await tryExec(sql, "alter table quotations alter column customer_id drop not null");
  await tryExec(sql, "alter table quotations add column if not exists tax_pending text");
  await tryExec(sql, "alter table quotations add column if not exists pdf_options jsonb");
  await tryExec(sql, "alter table settings add column if not exists ro_settings jsonb");
  await ensureManufacturingTables(sql);
  await tryExec(sql, "alter table settings add column if not exists ro_next_number bigint");
  await tryExec(sql, "alter table settings add column if not exists ro_number_year text");
  await tryExec(sql, "alter table settings add column if not exists ro_picture_folder text");

  await tryExec(sql, "alter table purchase_items add column if not exists unit_label text");
  await tryExec(sql, "alter table purchase_order_items add column if not exists unit_label text");
  await tryExec(sql, "alter table delivery_note_items add column if not exists extra_desc text");
  await ensureItemCatalog(sql);
  await ensureTaxRates(sql);
  await ensurePlaces(sql);
  await ensurePosBarcode(sql);
  await migrateChartOfAccounts(sql);
}

async function backfillManualJvNumbers(sql: Sql) {
  try {
    const missing = await sql.query<{ id: string }>(
      `select id from vouchers
       where coalesce(jv_no, '') = ''
         and coalesce(source_type, 'Manual') in ('', 'Manual')
         and coalesce(reversal_of, '') = ''
         and coalesce(voucher_type, '') not in ('REVERSAL', 'PAYROLL_REV')
       order by entry_no asc`,
    );
    if (!missing.length) return;
    const st = await sql.query<{ jv_prefix: string; next_jv_no: number }>(
      "select coalesce(jv_prefix, 'JV-') as jv_prefix, coalesce(next_jv_no, 1)::int as next_jv_no from settings where id = 'company'",
    );
    const prefix = String(st[0]?.jv_prefix || "JV-").trim() || "JV-";
    let next = asNum(st[0]?.next_jv_no) || 1;
    const usedRows = await sql.query<{ jv_no: string }>(
      "select jv_no from vouchers where coalesce(jv_no, '') <> ''",
    ).catch(() => [] as Array<{ jv_no: string }>);
    const used = new Set(usedRows.map((r) => String(r.jv_no)));
    let width: number | "auto" = "auto";
    try {
      const widths = await sql.query<{ doc_number_widths: string }>(
        "select coalesce(doc_number_widths, '') as doc_number_widths from settings where id = 'company'",
      );
      width = widthFor(widths[0]?.doc_number_widths, "journal");
    } catch {
      width = "auto";
    }
    const saved = [...used].map((no) => ({ no }));
    for (const row of missing) {
      let guard = 0;
      let no = "";
      while (guard < 100000) {
        const choice = chooseNextSequence({
          prefix,
          saved,
          counter: next,
          width,
          legacyWidth: 4,
          atLeast: next,
        });
        no = choice.formatted;
        next = choice.next + 1;
        if (!used.has(no)) break;
        guard += 1;
      }
      if (!no || used.has(no)) continue;
      used.add(no);
      saved.push({ no });
      await sql.query("update vouchers set jv_no = $1 where id = $2 and coalesce(jv_no, '') = ''", [no, row.id]);
    }
    await sql.query("update settings set next_jv_no = greatest(next_jv_no, $1) where id = 'company'", [next]);
  } catch {
    /* older books without jv_no */
  }
}

/** Label-only: CHEQUE → PDC. Never reverses or rewrites posted journals. */
async function relabelChequeMethodAsPdc(sql: Sql) {
  try {
    await sql.query("update receipts set payment_method = 'PDC' where upper(btrim(payment_method)) = 'CHEQUE'");
    await sql.query("update vendor_payments set payment_method = 'PDC' where upper(btrim(payment_method)) = 'CHEQUE'");
    await sql.query(
      `update receipts set pdc_status = 'PENDING'
       where upper(btrim(payment_method)) in ('PDC','CHEQUE') and coalesce(pdc_status,'') = ''`,
    );
    await sql.query(
      `update vendor_payments set pdc_status = 'PENDING'
       where upper(btrim(payment_method)) in ('PDC','CHEQUE') and coalesce(pdc_status,'') = ''`,
    );
  } catch {
    /* older books */
  }
}

async function ensureChequePrintSchema(sql: Sql) {
  await tryExec(
    sql,
    `create table if not exists cheque_templates (
      id text primary key,
      name text not null,
      bank_account_code text not null default '',
      orientation text not null default 'landscape',
      page_width_mm numeric not null default 190,
      page_height_mm numeric not null default 85,
      shift_right_mm numeric not null default 0,
      shift_down_mm numeric not null default 0,
      width_extend_mm numeric not null default 0,
      fields_json text not null default '{}',
      payee_prefix text not null default '**',
      payee_suffix text not null default '**',
      payee_wrap boolean not null default false,
      amount_prefix text not null default '**',
      amount_suffix text not null default '**',
      amount_no_trailing_zeros boolean not null default false,
      words_prefix text not null default '**',
      words_suffix text not null default '**',
      words_caps boolean not null default false,
      crossing text not null default 'Cross A/C Payee + Or Bearer',
      words_style text not null default 'UK',
      date_format text not null default 'DD/MM/YYYY',
      payee_rtl boolean not null default false,
      font_family text not null default 'Noto Sans',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
  );
  await tryExec(sql, "alter table accounts add column if not exists cheque_template_id text");
  await tryExec(sql, "alter table vendor_payments add column if not exists cheque_printed_at timestamptz");
  await tryExec(sql, "alter table cheque_templates add column if not exists feed_orientation text not null default ''");
  await tryExec(sql, "alter table cheque_templates add column if not exists paper_source text not null default 'Manual Feed'");
  await tryExec(sql, "alter table cheque_templates add column if not exists words_wrap_mm numeric not null default 0");
  await tryExec(sql, "alter table cheque_templates add column if not exists words_fit text not null default 'wrap'");
  await tryExec(sql, "alter table cheque_templates add column if not exists words_line_height numeric not null default 1.25");
  await tryExec(sql, "alter table cheque_templates add column if not exists printer_paper text not null default 'leaf'");
  await tryExec(sql, "alter table cheque_templates add column if not exists page_unit text not null default 'mm'");
  await tryExec(sql, "alter table cheque_templates add column if not exists print_start_side text not null default 'amount'");
  await tryExec(sql, "update cheque_templates set feed_orientation = orientation where coalesce(feed_orientation,'') = ''");
  await tryExec(sql, "update cheque_templates set print_start_side = 'amount' where coalesce(print_start_side,'') = ''");
  try {
    const rows = await sql.query<{ id: string; fields_json: string; font_family: string }>(
      "select id, fields_json, font_family from cheque_templates",
    );
    for (const row of rows) {
      const font = String(row.font_family || "Noto Sans");
      let rawW = 0;
      let rawSize = 0;
      try {
        const obj = JSON.parse(String(row.fields_json || "{}")) as { crossing?: { w?: number; size?: number } };
        rawW = Number(obj?.crossing?.w);
        rawSize = Number(obj?.crossing?.size);
      } catch {
        continue;
      }
      if (Number.isFinite(rawW) && rawW > 0 && rawW < 50 && Number.isFinite(rawSize) && rawSize >= 6 && rawSize < 10) continue;
      const fields = parseChequeFields(row.fields_json, font);
      fields.crossing = standardCrossingField(font);
      await sql.query("update cheque_templates set fields_json = $1, updated_at = now() where id = $2", [
        JSON.stringify(fields),
        row.id,
      ]);
    }
  } catch {
    /* older books */
  }
  const adcbFields = JSON.stringify(adcbChequeFields());
  const adcbLayout = "adcb-200x110-v1";
  // The first cheque layout is a named UAE bank's leaf; a company of another country gets the same positions under a neutral name.
  const books = await sql.query<{ tax_regime: string | null }>("select tax_regime from settings where id = 'company'").catch(() => []);
  const bookRegime = String(books[0]?.tax_regime || "").trim().toUpperCase();
  const chequeTemplateName = !bookRegime || bookRegime === "AE" ? "ADCB Current Account" : "Default cheque layout";
  await tryExec(sql, "alter table settings add column if not exists cheque_layout_rev text not null default ''");
  try {
    const revRows = await sql.query<{ rev: string }>(
      "select coalesce(cheque_layout_rev, '') as rev from settings where id = 'company'",
    );
    const applied = String(revRows[0]?.rev || "") === adcbLayout;
    const existing = await sql.query<{ id: string }>("select id from cheque_templates where id = 'chq-adcb'");
    if (!applied && existing.length) {
      await sql.query(
        `update cheque_templates set
          orientation = 'portrait',
          feed_orientation = 'portrait',
          paper_source = 'Multi-Purpose Tray',
          print_start_side = 'amount',
          page_unit = 'mm',
          printer_paper = 'leaf',
          page_width_mm = 200,
          page_height_mm = 110,
          shift_right_mm = 17,
          shift_down_mm = 10,
          width_extend_mm = 0,
          words_line_height = 2.2,
          words_fit = 'wrap',
          crossing = 'A/C Payee Only',
          fields_json = $1,
          updated_at = now()
         where id = 'chq-adcb'`,
        [adcbFields],
      );
      await sql.query("update settings set cheque_layout_rev = $1 where id = 'company'", [adcbLayout]);
    } else if (!existing.length) {
      await sql.query(
        `insert into cheque_templates (
          id, name, bank_account_code, orientation, crossing, words_style, date_format,
          payee_prefix, payee_suffix, amount_prefix, amount_suffix, words_prefix, words_suffix, fields_json,
          feed_orientation, paper_source, words_wrap_mm, page_width_mm, page_height_mm,
          shift_right_mm, shift_down_mm, width_extend_mm, words_line_height, words_fit, print_start_side
        ) values ($1,$2,$3,'portrait','A/C Payee Only','UK','DD/MM/YYYY','**','**','**','**','**','**',$4,'portrait','Multi-Purpose Tray',0,200,110,17,10,0,2.2,'wrap','amount')`,
        ["chq-adcb", chequeTemplateName, "1001", adcbFields],
      );
      await sql.query("update settings set cheque_layout_rev = $1 where id = 'company'", [adcbLayout]);
    }
    await sql.query("update accounts set cheque_template_id = 'chq-adcb' where code = '1001' and coalesce(cheque_template_id,'') = ''");
  } catch {
    /* older books */
  }
}

async function renameAccountCode(sql: Sql, from: string, to: string, name: string, type: string) {
  const dest = await sql.query<{ n: number }>("select count(*)::int as n from accounts where code = $1", [to]).catch(() => [{ n: 0 }]);
  const src = await sql.query<{ n: number }>("select count(*)::int as n from accounts where code = $1", [from]).catch(() => [{ n: 0 }]);
  if ((src[0]?.n || 0) > 0 && (dest[0]?.n || 0) === 0) {
    await tryExec(sql, `update accounts set code = '${to}', name = '${name.replace(/'/g, "''")}', type = '${type}' where code = '${from}'`);
  }
  await tryExec(sql, `update voucher_lines set account_code = '${to}' where account_code = '${from}'`);
  if ((src[0]?.n || 0) > 0 && (dest[0]?.n || 0) > 0) {
    await tryExec(sql, `delete from accounts where code = '${from}'`);
  }
}

export async function migrateChartOfAccounts(sql: Sql) {
  await renameAccountCode(sql, "6002", "2010", "VAT (Receivable)", "ASSET");
  await renameAccountCode(sql, "9500", "10002", "Income", "REVENUE");
  await renameAccountCode(sql, "9501", "10003", "Commission Received", "REVENUE");
  await renameAccountCode(sql, "9502", "10004", "Purchase Discounts", "REVENUE");
  await renameAccountCode(sql, "9503", "10005", "Deductions Recovered", "REVENUE");
  const extra = [
    ["12002", "Purchase Returns", "EXPENSE", true],
    ["12003", "Freight & Customs", "EXPENSE", false],
    ["9007", "Partners' Drawings", "EQUITY", false],
    ["2010", "VAT (Receivable)", "ASSET", true],
    ["10002", "Income", "REVENUE", true],
    ["10003", "Commission Received", "REVENUE", false],
    ["10004", "Purchase Discounts", "REVENUE", true],
    ["10005", "Deductions Recovered", "REVENUE", true],
  ] as const;
  for (const [code, name, type, sys] of extra) {
    await tryExec(
      sql,
      `insert into accounts (id, code, name, type, is_system, is_active)
       values ('coa-${code}', '${code}', '${name.replace(/'/g, "''")}', '${type}', ${sys}, true)
       on conflict (code) do nothing`,
    );
  }
  await tryExec(
    sql,
    `insert into items (id, code, name, sales_description, purchase_description, unit_price, cost_price, unit, stock_qty, is_service, item_type, item_kind, expense_account, is_active)
     select 'item-tools', 'TLS-FIT', 'Tools & Fittings', 'Tools & Fittings', 'Tools & Fittings', 0, 0, 'NOS', 0, true, 'PURCHASE', 'EXPENSE', '12001', true
     where not exists (select 1 from items where lower(name) = 'tools & fittings')`,
  );
  try {
    const { ensureOperatingRevenue } = await import("@/lib/server/income-accounts");
    await ensureOperatingRevenue(sql);
  } catch (err) {
    if ((err as { code?: string })?.code !== "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") throw err;
  }
}

export async function ensureKeyboardShortcutsSchema(sql: Sql) {
  await tryExec(
    sql,
    `create table if not exists keyboard_shortcuts (
      user_id text not null,
      action_key text not null,
      combo text not null default '',
      updated_at timestamptz not null default now(),
      primary key (user_id, action_key)
    )`,
  );
}

async function renameSeededAccountLabels(sql: Sql) {
  for (const row of SEEDED_ACCOUNT_RENAMES) {
    for (const previous of row.previous) {
      const next = seededAccountRename(row.code, previous);
      if (!next) continue;
      await tryExec(
        sql,
        `update accounts set name = '${next.replace(/'/g, "''")}', updated_at = now()
         where lower(code) = '${row.code}' and lower(btrim(name)) = lower(btrim('${previous.replace(/'/g, "''")}'))`,
      );
    }
  }
}

export async function maybeRepairBooks(sql: Sql) {
  await ensureLedgerSchema(sql);
  await ensureKeyboardShortcutsSchema(sql);
  await tryExec(sql, "alter table whatsapp_messages add column if not exists company_id text not null default 'company'");
  await tryExec(sql, "alter table settings alter column pdc_alert_days drop not null");
  await renameSeededAccountLabels(sql);
  await tagSourceDocumentPartyLines(sql);
  let ver: number;
  try {
    ver = asNum((await sql.query<{ ledger_version: number }>("select ledger_version from settings where id = 'company'"))[0]?.ledger_version);
  } catch {
    ver = 0;
  }
  if (ver < 7) {
    /* Do not rebuild posted journals. Existing books already at ledger_version 7. */
  }
}
