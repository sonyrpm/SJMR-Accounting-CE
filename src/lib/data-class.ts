/** Every company table is master/configuration, transaction/derived, or application-level.
 *  Clear Transactions refuses an unclassified table instead of guessing.
 */

export const MASTER_TABLES = [
  "expense_entry_groups",
  "petty_cash_people",
  "price_lists",
  "price_list_items",
  "repeat_invoices",
  "bank_rules",
  "petty_cash_controls",
  "expense_entry_preferences",
  "year_end_config",
  "year_end_guard",
  "staff_users",
  "dashboard_preferences",
  "user_preferences",
  "dashboard_reminders",
  "dashboard_reminder_events",
  "dashboard_alert_receipts",
  "settings",
  "accounts",
  "customers",
  "suppliers",
  "items",
  "item_units",
  "manufacturing_boms", "manufacturing_bom_lines",
  "employees",
  "company_holidays",
  "places_of_supply",
  "tax_rates",
  "tax_groups",
  "inventory_categories",
  "inventory_units",
  "cheque_templates",
  "cheque_writer_settings",
  "keyboard_shortcuts",
  "whatsapp_settings",
  "barcode_label_presets",
  "tally_maps",
  "cwv_maps",
] as const;

/** Children before parents so a delete does not break a foreign key. */
export const TRANSACTION_DELETE_ORDER = [
  "manufacturing_operation_lines", "manufacturing_operations",
  "save_requests",
  "expense_entry_requests",
  "year_end_periods",
  "year_end_runs",
  "year_end_legacy",
  "party_balance_fixes",
  "party_import_batches",
  "tax_return_adjustments",
  "tax_return_payments",
  "tax_return_settlements",
  "dashboard_vat_submissions",
  "document_tax",
  "job_billing_archive",
  "job_billing",
  "job_hours",
  "job_variations",
  "job_retired_nos",
  "jobs",
  "barcode_print_log",
  "pos_sale_requests",
  "whatsapp_messages",
  "tally_import_vouchers",
  "tally_imports",
  "cwv_import_rows",
  "quickbooks_imported_docs",
  "cwv_line_units",
  "asset_dep_conversions",
  "cwv_imports",
  "advance_recoveries",
  "payroll_run_lines",
  "employee_payments",
  "employee_advances",
  "employee_timesheets",
  "payroll_runs",
  "receipt_allocations",
  "vendor_payment_allocations",
  "stock_shortage_settles",
  "stock_shortages",
  "stock_alloc",
  "stock_value_events",
  "inventory_adjustment_lines",
  "inventory_adjustments",
  "stock_layers",
  "stock_movements",
  "voucher_lines",
  "vouchers",
  "delivery_note_items",
  "delivery_notes",
  "invoice_items",
  "credit_note_items",
  "credit_notes",
  "proforma_items",
  "quotation_items",
  "purchase_order_items",
  "purchase_items",
  "debit_notes",
  "vendor_payments",
  "receipts",
  "invoices",
  "proformas",
  "quotations",
  "purchase_orders",
  "purchases",
  "cloud_backup_log",
  "audit_logs",
  "developer_actions",
  "bulk_edit_runs",
  "repeat_invoice_runs",
  "payment_reminders",
  "employee_settlement_recoveries",
  "employee_settlements",
  "staff_provisions",
  "employee_leaves",
  "bank_ticks",
  "bank_lines",
  "bank_recons",
  "petty_cash_posts",
  "petty_cash_entries",
  "coh_send_log",
  "document_creators",
  "gst_doc_extra",
  "einvoice_inbox",
] as const;

/** Login, schema bookkeeping and developer diagnostics. Not company transactions.
 *  sjmr_schema_ready is an older marker (name + version only). It is not business data.
 *  Restore must not treat a copied marker as proof that migrations finished.
 */
export const APPLICATION_TABLES = [
  "_migrations",
  "developer_errors",
  "sjmr_schema_ready",
  "user",
  "session",
  "account",
  "verification",
] as const;

export const DOCUMENT_SEQUENCES = [
  "next_invoice_no",
  "next_proforma_no",
  "next_receipt_no",
  "next_credit_note_no",
  "next_voucher_no",
  "next_purchase_no",
  "next_purchase_order_no",
  "next_vendor_payment_no",
  "next_delivery_no",
  "next_debit_note_no",
  "next_quotation_no",
  "next_jv_no",
  "next_emp_payment_no",
  "next_payroll_no",
  "next_advance_no",
  "next_adj_no",
] as const;

const MASTER = new Set<string>(MASTER_TABLES);
const TRANSACTION = new Set<string>(TRANSACTION_DELETE_ORDER);
const APPLICATION = new Set<string>(APPLICATION_TABLES);

export function tableKind(name: string): "master" | "transaction" | "application" | "unknown" {
  const key = String(name || "").trim().toLowerCase();
  if (MASTER.has(key)) return "master";
  if (TRANSACTION.has(key)) return "transaction";
  if (APPLICATION.has(key)) return "application";
  return "unknown";
}

export function unclassifiedTables(names: Iterable<string>): string[] {
  const out: string[] = [];
  for (const name of names) {
    const key = String(name || "").trim();
    if (!key) continue;
    if (tableKind(key) === "unknown") out.push(key);
  }
  return out.sort();
}

/** Parents first, for backup export and restore insert.
 *  Every name here is required by the supported schema. A missing one stops the backup.
 *  There is no optional legacy business table: a table that is not created anymore is not listed.
 */
export const BACKUP_TABLES: string[] = [
  ...MASTER_TABLES,
  ...[...TRANSACTION_DELETE_ORDER].reverse(),
];

/** Engine or auth tables that are not company books and must not be treated as forgotten business data. */
export const BACKUP_SKIP_TABLES = [
  ...APPLICATION_TABLES,
  "spatial_ref_sys",
  "geometry_columns",
  "geography_columns",
] as const;

export function clearPlan(existing: Iterable<string>): {
  unknown: string[];
  deleteOrder: string[];
  keep: string[];
} {
  const have = [...existing].map((name) => String(name || "").trim()).filter(Boolean);
  const unknown = unclassifiedTables(have);
  const present = new Set(have.map((name) => name.toLowerCase()));
  return {
    unknown,
    deleteOrder: TRANSACTION_DELETE_ORDER.filter((name) => present.has(name)),
    keep: have.filter((name) => tableKind(name) !== "transaction" && tableKind(name) !== "unknown"),
  };
}

export const CLEAR_EXTERNAL_NOTE =
  "PDF files already saved on disk, backup files, and WhatsApp messages already delivered on a phone stay where they are. This clear does not unsend a message or delete another company's books.";


