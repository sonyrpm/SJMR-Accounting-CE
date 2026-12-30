export type Staff = {
  id: string;
  user_id: string;
  username: string | null;
  name: string;
  email: string | null;
  role: string;
  permissions: string;
  is_active: boolean;
  must_change_password?: boolean;
};

export type Setting = {
  id: string;
  company_name: string;
  company_short_name: string;
  company_name_ar: string;
  address: string;
  phone: string;
  email: string;
  vat_trn: string;
  invoice_prefix: string;
  proforma_prefix: string;
  credit_note_prefix: string;
  purchase_prefix: string;
  purchase_order_prefix: string;
  vendor_payment_prefix: string;
  debit_note_prefix: string;
  receipt_prefix: string;
  receipt_numbering: string;
  allow_voucher_number_skip?: boolean;
  vendor_payment_numbering: string;
  customer_numbering: string;
  vendor_numbering: string;
  jv_prefix: string;
  next_jv_no: number;
  next_invoice_no: number;
  next_proforma_no: number;
  next_receipt_no: number;
  next_credit_note_no: number;
  next_voucher_no: number;
  next_purchase_no: number;
  next_purchase_order_no: number;
  next_vendor_payment_no: number;
  next_debit_note_no: number;
  next_delivery_no: number;
  vat_rate: number;
  default_tax_percent?: number;
  place_of_supply: boolean;
  logo_url: string | null;
  stamp_url: string | null;
  signature_url: string | null;
  /** Fix 769: the signature on this document is the creating user's own picture (Fix 337); a voucher design picture must not replace it. */
  signature_user_own?: boolean;
  stamp_size_pt: number;
  signature_size_pt: number;
  stamp_offset_pt: number;
  signature_offset_pt: number;
  stamp_offset_y_pt: number;
  signature_offset_y_pt: number;
  bank_details: string | null;
  cash_accounts: string;
  currency: string;
  /** Tax regime of the company ("AE", "IN"); empty for old books. */
  tax_regime: string;
  /** Company country code ("AE", "IN"); empty for old books (Fix 405 reads it for the party tax treatment list). */
  country_code?: string;
  currency_symbol: string;
  /** Show the currency mark on screens and documents. */
  currency_symbols_on?: boolean;
  /** Reports: the mark only on subtotal, taxable, tax and grand total. */
  currency_totals_only?: boolean;
  /** Mark size as a percent of the amount text. 100 matches the amount. */
  currency_symbol_scale?: number;
  /** Fix 115: decimal places printed on invoices (0 to 3); empty = the books' decimals. */
  invoice_decimals?: number | null;
  /** Fix 122: recent / owing name lists and balances beside names (administrator switch). */
  smart_party_lists?: boolean;
  /** Fix 217: an empty item box lists only the items this customer / vendor already had (Settings > Inventory switch). */
  smart_item_lists?: boolean;
  allow_typed_lines?: boolean;
  /** Fix 855: the customer row and the line facts of the sales forms */
  sale_customer_row?: boolean;
  /** Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity */
  price_lists_on?: boolean;
  repeat_invoices_on?: boolean;
  reminders_on?: boolean;
  reminder_first_days?: number;
  reminder_again_days?: number;
  reminder_text?: string;
  staff_benefits_on?: boolean;
  staff_benefits?: string;
  /** Fix 935: bank reconciliation */
  bank_recon_on?: boolean;
  bank_auto_on?: boolean;
  bank_auto_days?: number;
  bank_protect_on?: boolean;
  /** Fix 934: "SHOW" | "WARN" | "STOP" when an invoice takes the customer above the credit limit. */
  credit_limit_rule?: string;
  credit_overdue_on?: boolean;
  credit_overdue_days?: number;
  credit_count_cheques?: boolean;
  sale_line_facts?: boolean;
  einvoice_receive_provider?: string;
  einvoice_receive?: boolean;
  user_signatures?: boolean;
  /** Fix 258: a leftover up to the limit is settled as a small discount by the receipt that leaves it. */
  small_balance_settle?: boolean;
  small_balance_limit?: number;
  /** Fix 262: UAE e-invoicing switch (off by default) and the seller's trade licence (TL / EID / PAS / CD). */
  einvoice_enabled?: boolean;
  trade_license_no?: string;
  trade_license_type?: string;
  trade_license_authority?: string;
  einvoice_iban?: string;
  /** Fix 629: exemption reason code (DL8.46.1-4) on exempt e-invoices. */
  einvoice_exempt_reason?: string;
  /** Fix 639: tax setup of a General company (JSON text, see tax/packs/gen/profile.ts). */
  general_tax?: string;
  /** Fix 651: General print profile (JSON: date format, registration number, legal note, currency code beside the total). */
  general_print?: string;
  /** Fix 645: Arabic allowed on General documents (Invoice Design switch, default off). */
  general_arabic?: boolean;
  einvoice_free_plan?: boolean;
  einvoice_auto_lock?: boolean;
  quotation_reference_on?: boolean;
  gst_einvoice_applicable?: boolean;
  gst_hsn_min_digits?: number;
  gst_doc_extras?: boolean;
  invoice_design: string;
  invoice_title_en: string;
  invoice_title_ar: string;
  invoice_text_size: string;
  invoice_accent: string;
  invoice_lang: string;
  invoice_top_mm: number;
  invoice_company_size: string;
  invoice_title_size: string;
  invoice_print_opts: string;
  show_stamp_on_pdf: boolean;
  software_name: string;
  software_logo_url: string | null;
  software_icon_url: string | null;
  invoice_pdf_folder: string;
  pdf_root_folder: string;
  negative_stock_warn: boolean;
  negative_stock_block: boolean;
  invoice_table_header_color: string;
  invoice_table_header_text: string;
  quotation_prefix: string;
  next_quotation_no: number;
  sales_discount_enable: boolean;
  auto_download_pdf: boolean;
  show_tally2_total_row: boolean;
  coh_xlsx_path: string;
  coh_cash_sheet: string;
  coh_pdc_sheet: string;
  coh_enabled?: boolean;
  /** Fix 409: UAE item line VAT rounding (Developer switch). null = not set = on. */
  vat_line_rounding?: boolean | null;
  incl_vat_rate_2dp?: boolean | null;
  /** Fix 673: company default of the PAID stamp. null = a company made before the stamp had a choice (it keeps showing); false = off (every new company). */
  paid_stamp_on?: boolean | null;
  coh_target_type?: "worksheet" | "table";
  coh_cash_table?: string;
  coh_pdc_table?: string;
  /** Fix 666: JSON of the company's COH Excel layout; empty = the old fixed columns. */
  coh_layout?: string;
  coh_options?: string;
  backup_folder: string;
  backup_encryption_enabled?: boolean;
  backup_password_on?: boolean;
  hide_delete_buttons: boolean;
  tally_admin_enabled: boolean;
  admin_locked_edit_enabled?: boolean;
  admin_journal_edit_enabled?: boolean;
  show_import_export: boolean;
  /** India GST: export and SEZ sale types on invoices (default off). */
  gst_export_enabled?: boolean;
  /** India GST: 'Input tax credit' choice on purchase bills (default on). */
  itc_blocked_enabled?: boolean;
  /** India GST: SEZ supply with IGST inside the company's own state (default off). */
  gst_sez_same_state?: boolean;
  /** UAE: a debit note on a reverse-charge bill reverses the input / output VAT pair (default off). */
  rc_debit_pair?: boolean;
  pdc_alert_days: number | null;
  price_memory_enabled: boolean;
  module_flags: string;
  export_admin_flags: string;
  ui_new_window_browser: boolean;
  ui_new_window_electron: boolean;
  ui_scroll_browser: boolean;
  ui_scroll_electron: boolean;
  ui_hscroll_browser: boolean;
  ui_hscroll_electron: boolean;
  ui_save_delay_sec: number;
  ui_calc_enabled: boolean;
  ui_calc_size: string;
  wa_user_enabled: boolean;
  wa_show_log: boolean;
  wa_btn_invoice: boolean;
  wa_btn_receipt: boolean;
  wa_btn_proforma: boolean;
  wa_btn_credit_note: boolean;
  wa_btn_customer: boolean;
  wa_btn_send_me: boolean;
  invoice_header_override: boolean;
  invoice_header_pt: number;
  invoice_header_pad: number;
  job_work_enabled: boolean;
  job_settings: string;
  allow_manual_item_code: boolean;
  pos_prefs: string;
  barcode_prefs: string;
  doc_number_widths: string;
  /** Fix 929: the first number per series (kind and printed prefix), JSON text. */
  doc_number_starts?: string;
  employee_prefix: string;
  advance_prefix: string;
  payroll_prefix: string;
  emp_payment_prefix: string;
  next_employee_no: number;
  next_advance_no: number;
  next_payroll_no: number;
  next_emp_payment_no: number;
  round_off_policy: string;
  invoice_below_paid?: string;
  purchase_edit_lock?: boolean;
  website?: string;
  /** Fix 55: JSON — one saved design profile per invoice layout. */
  invoice_layout_profiles?: string;
  /** Fix 61: custom style for the active layout (scoped and checked by invoice-css.ts). */
  invoice_custom_css?: string;
  /** Fix 61: JSON list of added layouts, and the id of the one selected in Invoice design ("" = a built-in layout). */
  invoice_custom_layouts?: string;
  invoice_custom_active?: string;
  /** Fix 436: Invoice Design tools switches (JSON, all off by default) and the company's saved designs (JSON list). */
  invoice_design_tools?: string;
  invoice_design_presets?: string;
  /** Fix 441: a separate design per document type (JSON {on, map}); off = every document prints with the invoice design. */
  invoice_doc_layouts?: string;
  /** Fix 742: the company's report design (JSON text, Settings > Report design); empty = the standard design. */
  report_design?: string;
  numbering_mode: string;
  fy_start: string;
  /** GST state code of the company (packs with party states) and its registered legal name. */
  state_code: string;
  legal_name: string;
  /** City and PIN code of the company (packs with party states; used by the e-invoice file). */
  city: string;
  pincode: string;
};

export type Customer = {
  party_details?: string;
  id: string;
  customer_code: string;
  name: string;
  name_ar: string | null;
  phone1: string | null;
  phone2: string | null;
  fax: string | null;
  email: string | null;
  address: string | null;
  trn: string | null;
  balance: number;
  notes: string | null;
  is_active: boolean;
  whatsapp_number: string;
  whatsapp_enabled: boolean;
  whatsapp_auto: boolean;
  place_of_supply_id: string;
  /** City and PIN code (packs with party states). */
  city?: string;
  pincode?: string;
  /** Fix 405: tax treatment code from the tax pack; empty = worked out from the tax number and country. */
  tax_treatment?: string;
  /** Fix 629: 'business' / 'consumer' for UAE e-invoicing; empty = a TRN means business. */
  buyer_type?: string;
  /** Fix 766: the start choice of the "Simple receipt" tick on this customer's next receipt. */
  simple_receipt?: boolean;
  /** Fix 936 */
  price_list_id?: string;
  no_reminders?: boolean;
  /** Fix 956 (General): pays no tax, with the certificate number and its last day ("" = none). */
  tax_free?: boolean;
  tax_free_cert?: string;
  tax_free_until?: string;
  /** Fix 406: credit days, terms label and credit limit (null = none). */
  payment_terms_days?: number | null;
  payment_terms_label?: string;
  credit_limit?: number | null;
};

export type Supplier = {
  party_details?: string;
  id: string;
  supplier_code: string;
  name: string;
  phone: string | null;
  phone2?: string | null;
  mobile: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  trn: string | null;
  balance: number;
  notes: string | null;
  is_active: boolean;
  /** The supplier's state (a place of supply row); empty for a pack without party states. */
  place_of_supply_id: string;
  /** Fix 405: tax treatment code from the tax pack; empty = worked out from the tax number and country. */
  tax_treatment?: string;
  /** Fix 406: credit days, terms label and credit limit (null = none). */
  payment_terms_days?: number | null;
  payment_terms_label?: string;
  credit_limit?: number | null;
};

export type Item = {
  id: string;
  code: string | null;
  name: string;
  name_ar: string | null;
  description: string | null;
  sales_description: string | null;
  purchase_description: string | null;
  unit_price: number;
  cost_price: number;
  unit: string;
  stock_qty: number;
  min_stock: number;
  is_active: boolean;
  is_service: boolean;
  item_kind: string;
  is_assembly?: boolean;
  expense_account: string | null;
  item_type: string;
  category_id: string | null;
  category_name: string | null;
  default_sales_unit?: string | null;
  default_purchase_unit?: string | null;
  secondary_unit?: string | null;
  secondary_factor?: number | null;
  secondary_sales_price?: number | null;
  secondary_purchase_price?: number | null;
  pack_label?: string | null;
  /** HSN / SAC code (packs with an item tax code); empty otherwise. */
  hsn_code?: string;
};

export type LineInput = {
  itemId?: string | null;
  description: string;
  extraDesc?: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
};

export type DocLine = LineInput & { id: string; sort_order: number };

export function n(v: unknown): number {
  const x = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(x) ? x : 0;
}

export function isoDate(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v.slice(0, 10);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

