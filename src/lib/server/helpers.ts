import { bankDays } from "@/lib/bank-recon";
import { reminderDays } from "@/lib/payment-reminders";
import { creditOverdueDays, creditRuleOf } from "@/lib/credit-limit";
import { moduleInLicence } from "@/lib/module-flags";
import type { Sql } from "@/lib/db";
import { asBool, asDate, asNum, asStr, beginSavepoint, releaseSavepoint, rollbackSavepoint } from "@/lib/app-db";
import { padNo } from "@/lib/ids";
import { chooseNextSequence, nextAfterVoucherSkip, resolvePrefix, specForKind, specForNextField, startNumberFor, suffixOf, widthFor, YEARLY_KINDS, type DocSeqSpec, type SavedNumber } from "@/lib/doc-sequence";
import { money } from "@/lib/money";
import { inclRateOf } from "@/lib/incl-vat-split";
import { smallBalanceLimit } from "@/lib/small-balance";
import { localTodayISO } from "@/lib/utils";
import { normalizeExtra } from "@/lib/extra-lines";
import { DEFAULT_SOFTWARE_ICON, DEFAULT_SOFTWARE_NAME } from "@/lib/brand";
import { SIGN_DEFAULT_PT, STAMP_DEFAULT_PT, clampMarkPt, clampOffsetPt, clampOffsetYPt } from "@/lib/mark-size";
import { clampSymbolScale } from "@/lib/currency-display";
import type { Customer, Item, Setting, Supplier } from "@/lib/types";
import { standardTaxRatePct } from "@/lib/tax/accounts";

export function mapSetting(row: Record<string, unknown>): Setting {
  return {
    id: asStr(row.id),
    company_name: asStr(row.company_name),
    company_short_name: asStr(row.company_short_name),
    company_name_ar: asStr(row.company_name_ar),
    address: asStr(row.address),
    phone: asStr(row.phone),
    email: asStr(row.email),
    vat_trn: asStr(row.vat_trn),
    invoice_prefix: asStr(row.invoice_prefix),
    proforma_prefix: asStr(row.proforma_prefix),
    credit_note_prefix: asStr(row.credit_note_prefix),
    purchase_prefix: asStr(row.purchase_prefix),
    purchase_order_prefix: asStr(row.purchase_order_prefix),
    vendor_payment_prefix: asStr(row.vendor_payment_prefix),
    debit_note_prefix: asStr(row.debit_note_prefix) || "DN/",
    receipt_prefix: asStr(row.receipt_prefix) || "RV-",
    allow_voucher_number_skip: row.allow_voucher_number_skip === true,
    receipt_numbering: /^manual$/i.test(asStr(row.receipt_numbering)) ? "manual" : "auto",
    vendor_payment_numbering: /^manual$/i.test(asStr(row.vendor_payment_numbering)) ? "manual" : "auto",
    customer_numbering: /^manual$/i.test(asStr(row.customer_numbering)) ? "manual" : "auto",
    vendor_numbering: /^manual$/i.test(asStr(row.vendor_numbering)) ? "manual" : "auto",
    jv_prefix: asStr(row.jv_prefix) || "JV-",
    next_jv_no: asNum(row.next_jv_no) || 1,
    next_invoice_no: asNum(row.next_invoice_no),
    next_proforma_no: asNum(row.next_proforma_no),
    next_receipt_no: asNum(row.next_receipt_no),
    next_credit_note_no: asNum(row.next_credit_note_no),
    next_voucher_no: asNum(row.next_voucher_no),
    next_purchase_no: asNum(row.next_purchase_no),
    next_purchase_order_no: asNum(row.next_purchase_order_no),
    next_vendor_payment_no: asNum(row.next_vendor_payment_no),
    next_debit_note_no: asNum(row.next_debit_note_no) || 1,
    next_delivery_no: asNum(row.next_delivery_no),
    vat_rate: asNum(row.vat_rate),
    place_of_supply: asBool(row.place_of_supply),
    logo_url: row.logo_url == null ? null : asStr(row.logo_url),
    stamp_url: row.stamp_url == null ? null : asStr(row.stamp_url),
    signature_url: row.signature_url == null ? null : asStr(row.signature_url),
    stamp_size_pt: clampMarkPt(asNum(row.stamp_size_pt) || STAMP_DEFAULT_PT, STAMP_DEFAULT_PT),
    signature_size_pt: clampMarkPt(asNum(row.signature_size_pt) || SIGN_DEFAULT_PT, SIGN_DEFAULT_PT),
    stamp_offset_pt: clampOffsetPt(row.stamp_offset_pt),
    signature_offset_pt: clampOffsetPt(row.signature_offset_pt),
    stamp_offset_y_pt: clampOffsetYPt(row.stamp_offset_y_pt),
    signature_offset_y_pt: clampOffsetYPt(row.signature_offset_y_pt),
    bank_details: row.bank_details == null ? null : asStr(row.bank_details),
    cash_accounts: asStr(row.cash_accounts),
    currency: asStr(row.currency) || "AED",
    tax_regime: asStr(row.tax_regime),
    currency_symbol: asStr(row.currency_symbol) && asStr(row.currency_symbol) !== "AED" ? asStr(row.currency_symbol) : "/dirham.svg",
    currency_symbols_on: row.currency_symbols_on !== false,
    currency_totals_only: row.currency_totals_only === true,
    currency_symbol_scale: clampSymbolScale(row.currency_symbol_scale),
    smart_party_lists: row.smart_party_lists !== false,
    smart_item_lists: row.smart_item_lists !== false,
    allow_typed_lines: row.allow_typed_lines !== false,
    sale_customer_row: row.sale_customer_row !== false,
    price_lists_on: row.price_lists_on === true, // Fix 936
    repeat_invoices_on: row.repeat_invoices_on === true,
    reminders_on: row.reminders_on === true,
    reminder_first_days: reminderDays(row.reminder_first_days, 3, 0),
    reminder_again_days: reminderDays(row.reminder_again_days, 7, 1),
    reminder_text: asStr(row.reminder_text),
    staff_benefits_on: row.staff_benefits_on === true,
    staff_benefits: asStr(row.staff_benefits),
    bank_recon_on: row.bank_recon_on === true, // Fix 935
    bank_auto_on: row.bank_auto_on !== false,
    bank_auto_days: bankDays(row.bank_auto_days ?? null),
    bank_protect_on: row.bank_protect_on !== false,
    credit_limit_rule: creditRuleOf(row.credit_limit_rule), // Fix 934
    credit_overdue_on: row.credit_overdue_on === true,
    credit_overdue_days: creditOverdueDays(row.credit_overdue_days),
    credit_count_cheques: row.credit_count_cheques === true,
    sale_line_facts: row.sale_line_facts !== false,
    einvoice_receive_provider: asStr(row.einvoice_receive_provider),
    einvoice_receive: row.einvoice_receive === true,
    user_signatures: row.user_signatures === true,
    small_balance_settle: row.small_balance_settle === true,
    small_balance_limit: smallBalanceLimit(row.small_balance_limit),
    einvoice_enabled: row.einvoice_enabled === true && moduleInLicence("einvoiceAE"), // Fix 277: needs the licence module too
    trade_license_no: row.trade_license_no == null ? "" : String(row.trade_license_no),
    trade_license_type: row.trade_license_type == null ? "" : String(row.trade_license_type),
    trade_license_authority: row.trade_license_authority == null ? "" : String(row.trade_license_authority),
    einvoice_free_plan: row.einvoice_free_plan !== false,
    einvoice_auto_lock: row.einvoice_auto_lock !== false,
    quotation_reference_on: row.quotation_reference_on === true,
    gst_einvoice_applicable: row.gst_einvoice_applicable === true && moduleInLicence("einvoiceIN"), // Fix 366: needs the licence module too
    gst_hsn_min_digits: [4, 6, 8].includes(Number(row.gst_hsn_min_digits)) ? Number(row.gst_hsn_min_digits) : 0,
    gst_doc_extras: row.gst_doc_extras !== false,
    einvoice_iban: row.einvoice_iban == null ? "" : String(row.einvoice_iban),
    einvoice_exempt_reason: row.einvoice_exempt_reason == null ? "" : String(row.einvoice_exempt_reason),
    // Fix 639: tax setup of a General company (JSON text; empty for UAE and India companies)
    general_tax: row.general_tax == null ? "" : String(row.general_tax),
    general_print: row.general_print == null ? "" : String(row.general_print),
    // Fix 645: a General company may print Arabic only when this is switched on (Invoice Design); default off
    general_arabic: row.general_arabic === true,
    invoice_decimals: row.invoice_decimals == null || row.invoice_decimals === "" ? null : asNum(row.invoice_decimals),
    invoice_design: asStr(row.invoice_design) || "tally",
    invoice_title_en: asStr(row.invoice_title_en) || "TAX INVOICE",
    invoice_title_ar: asStr(row.invoice_title_ar) || "فاتورة ضريبية",
    invoice_text_size: asStr(row.invoice_text_size) || "large",
    invoice_accent: asStr(row.invoice_accent) || "#0e7c7b",
    invoice_lang: asStr(row.invoice_lang) || "both",
    invoice_top_mm: asNum(row.invoice_top_mm),
    invoice_company_size: asStr(row.invoice_company_size) || "medium",
    invoice_title_size: asStr(row.invoice_title_size) || "large",
    invoice_print_opts: asStr(row.invoice_print_opts) || "{}",
    show_stamp_on_pdf: asBool(row.show_stamp_on_pdf),
    software_name: asStr(row.software_name) || DEFAULT_SOFTWARE_NAME,
    software_logo_url: asStr(row.software_logo_url) || DEFAULT_SOFTWARE_ICON,
    software_icon_url: asStr(row.software_icon_url) || DEFAULT_SOFTWARE_ICON,
    invoice_pdf_folder: asStr(row.invoice_pdf_folder) || "",
    pdf_root_folder: asStr(row.pdf_root_folder) || asStr(row.invoice_pdf_folder) || "",
    negative_stock_warn: row.negative_stock_warn == null ? true : asBool(row.negative_stock_warn),
    negative_stock_block: asBool(row.negative_stock_block),
    invoice_table_header_color: asStr(row.invoice_table_header_color) || "",
    invoice_table_header_text: asStr(row.invoice_table_header_text) || "#f4fffe",
    quotation_prefix: asStr(row.quotation_prefix) || "QT-",
    next_quotation_no: asNum(row.next_quotation_no) || 1,
    sales_discount_enable: asBool(row.sales_discount_enable),
    auto_download_pdf: row.auto_download_pdf == null ? true : asBool(row.auto_download_pdf),
    show_tally2_total_row: asBool(row.show_tally2_total_row),
    coh_xlsx_path: asStr(row.coh_xlsx_path),
    coh_cash_sheet: asStr(row.coh_cash_sheet),
    coh_pdc_sheet: asStr(row.coh_pdc_sheet),
    coh_enabled: row.coh_enabled !== false,
    vat_line_rounding: row.vat_line_rounding === false ? false : row.vat_line_rounding === true ? true : null,
    incl_vat_rate_2dp: row.incl_vat_rate_2dp === false ? false : row.incl_vat_rate_2dp === true ? true : null,
    paid_stamp_on: row.paid_stamp_on === false ? false : row.paid_stamp_on === true ? true : null,
    coh_target_type: row.coh_target_type === "table" ? "table" : "worksheet",
    coh_cash_table: asStr(row.coh_cash_table),
    coh_pdc_table: asStr(row.coh_pdc_table),
    coh_layout: asStr(row.coh_layout),
    coh_options: asStr(row.coh_options),
    backup_folder: asStr(row.backup_folder),
    backup_encryption_enabled: row.backup_encryption_enabled !== false,
    backup_password_on: Boolean(row.backup_own_key), // CE Fix 16: only on or off, the key itself never goes to a screen
    hide_delete_buttons: asBool(row.hide_delete_buttons),
    tally_admin_enabled: asBool(row.tally_admin_enabled),
    admin_locked_edit_enabled: row.admin_locked_edit_enabled === true,
    admin_journal_edit_enabled: row.admin_journal_edit_enabled !== false,
    show_import_export: row.show_import_export == null ? true : asBool(row.show_import_export),
    // India GST options (Fix 100): export / SEZ sales are off until switched on; input credit not allowed stays on as before
    gst_export_enabled: row.gst_export_enabled === true,
    itc_blocked_enabled: row.itc_blocked_enabled !== false,
    gst_sez_same_state: row.gst_sez_same_state === true,
    rc_debit_pair: row.rc_debit_pair === true,
    pdc_alert_days: row.pdc_alert_days == null || row.pdc_alert_days === "" ? null : asNum(row.pdc_alert_days),
    price_memory_enabled: asBool(row.price_memory_enabled),
    module_flags: asStr(row.module_flags) || "{}",
    export_admin_flags: asStr(row.export_admin_flags) || "{}",
    ui_new_window_browser: row.ui_new_window_browser == null ? false : asBool(row.ui_new_window_browser),
    ui_new_window_electron: row.ui_new_window_electron == null ? false : asBool(row.ui_new_window_electron),
    ui_scroll_browser: asBool(row.ui_scroll_browser),
    ui_scroll_electron: asBool(row.ui_scroll_electron),
    ui_hscroll_browser: asBool(row.ui_hscroll_browser),
    ui_hscroll_electron: asBool(row.ui_hscroll_electron),
    ui_save_delay_sec: Math.min(60, Math.max(1, Math.round(asNum(row.ui_save_delay_sec) || 10))),
    ui_calc_enabled: asBool(row.ui_calc_enabled),
    ui_calc_size: row.ui_calc_size === "small" || row.ui_calc_size === "large" ? String(row.ui_calc_size) : "medium",
    wa_user_enabled: row.wa_user_enabled == null ? true : asBool(row.wa_user_enabled),
    wa_show_log: row.wa_show_log == null ? true : asBool(row.wa_show_log),
    wa_btn_invoice: row.wa_btn_invoice == null ? true : asBool(row.wa_btn_invoice),
    wa_btn_receipt: row.wa_btn_receipt == null ? true : asBool(row.wa_btn_receipt),
    wa_btn_proforma: row.wa_btn_proforma == null ? true : asBool(row.wa_btn_proforma),
    wa_btn_credit_note: row.wa_btn_credit_note == null ? true : asBool(row.wa_btn_credit_note),
    wa_btn_customer: row.wa_btn_customer == null ? true : asBool(row.wa_btn_customer),
    wa_btn_send_me: asBool(row.wa_btn_send_me),
    invoice_header_override: asBool(row.invoice_header_override),
    invoice_header_pt: Math.min(16, Math.max(6, Math.round(asNum(row.invoice_header_pt) || 10))),
    invoice_header_pad: Math.min(15, Math.max(2, Math.round(asNum(row.invoice_header_pad) || 4))),
    job_work_enabled: asBool(row.job_work_enabled),
    job_settings: asStr(row.job_settings) || "{}",
    allow_manual_item_code: asBool(row.allow_manual_item_code),
    pos_prefs: asStr(row.pos_prefs) || "{}",
    barcode_prefs: asStr(row.barcode_prefs) || "{}",
    doc_number_widths: asStr(row.doc_number_widths) || "{}",
    doc_number_starts: asStr(row.doc_number_starts) || "{}",
    employee_prefix: asStr(row.employee_prefix) || "EMP/",
    advance_prefix: asStr(row.advance_prefix) || "ADV/",
    payroll_prefix: asStr(row.payroll_prefix) || "PR/",
    emp_payment_prefix: asStr(row.emp_payment_prefix) || "EP/",
    next_employee_no: asNum(row.next_employee_no) || 1,
    next_advance_no: asNum(row.next_advance_no) || 1,
    next_payroll_no: asNum(row.next_payroll_no) || 1,
    next_emp_payment_no: asNum(row.next_emp_payment_no) || 1,
    round_off_policy: asStr(row.round_off_policy),
    invoice_below_paid: asStr(row.invoice_below_paid).toUpperCase() === "CREDIT" ? "CREDIT" : "BLOCK",
    purchase_edit_lock: row.purchase_edit_lock !== false,
    website: asStr(row.website),
    invoice_layout_profiles: asStr(row.invoice_layout_profiles),
    invoice_custom_css: asStr(row.invoice_custom_css),
    invoice_custom_layouts: asStr(row.invoice_custom_layouts),
    invoice_custom_active: asStr(row.invoice_custom_active),
    invoice_design_tools: asStr(row.invoice_design_tools),
    invoice_design_presets: asStr(row.invoice_design_presets),
    invoice_doc_layouts: asStr(row.invoice_doc_layouts),
    report_design: asStr(row.report_design),
    numbering_mode: asStr(row.numbering_mode).toUpperCase() === "YEARLY" ? "YEARLY" : "CONTINUOUS",
    fy_start: asStr(row.fy_start),
    state_code: row.state_code ? asStr(row.state_code) : "",
    legal_name: row.legal_name ? asStr(row.legal_name) : "",
    city: row.city ? asStr(row.city) : "",
    pincode: row.pincode ? asStr(row.pincode) : "",
  };
}

export function mapCustomer(row: Record<string, unknown>): Customer {
  return {
    id: asStr(row.id),
    customer_code: asStr(row.customer_code),
    party_details: asStr(row.party_details),
    name: asStr(row.name),
    name_ar: row.name_ar == null ? null : asStr(row.name_ar),
    phone1: row.phone1 == null ? null : asStr(row.phone1),
    phone2: row.phone2 == null ? null : asStr(row.phone2),
    fax: row.fax == null ? null : asStr(row.fax),
    email: row.email == null ? null : asStr(row.email),
    address: row.address == null ? null : asStr(row.address),
    trn: row.trn == null ? null : asStr(row.trn),
    balance: asNum(row.balance),
    notes: row.notes == null ? null : asStr(row.notes),
    is_active: asBool(row.is_active),
    whatsapp_number: asStr(row.whatsapp_number),
    whatsapp_enabled: asBool(row.whatsapp_enabled),
    whatsapp_auto: asBool(row.whatsapp_auto),
    place_of_supply_id: row.place_of_supply_id ? asStr(row.place_of_supply_id) : "",
    city: row.city ? asStr(row.city) : "",
    pincode: row.pincode ? asStr(row.pincode) : "",
    tax_treatment: row.tax_treatment ? asStr(row.tax_treatment) : "",
    payment_terms_days: row.payment_terms_days == null || row.payment_terms_days === "" ? null : asNum(row.payment_terms_days),
    payment_terms_label: row.payment_terms_label ? asStr(row.payment_terms_label) : "",
    credit_limit: row.credit_limit == null || row.credit_limit === "" ? null : asNum(row.credit_limit),
    simple_receipt: row.simple_receipt === true,
    price_list_id: asStr(row.price_list_id), // Fix 936
    no_reminders: row.no_reminders === true,
    tax_free: row.tax_free === true, // Fix 956
    tax_free_cert: asStr(row.tax_free_cert),
    tax_free_until: row.tax_free_until ? asDate(row.tax_free_until).slice(0, 10) : "",
  };
}

export function mapSupplier(row: Record<string, unknown>): Supplier {
  return {
    id: asStr(row.id),
    supplier_code: asStr(row.supplier_code),
    party_details: asStr(row.party_details),
    name: asStr(row.name),
    phone: row.phone == null ? null : asStr(row.phone),
    phone2: row.phone2 == null ? null : asStr(row.phone2),
    mobile: row.mobile == null ? null : asStr(row.mobile),
    email: row.email == null ? null : asStr(row.email),
    address: row.address == null ? null : asStr(row.address),
    city: row.city == null ? null : asStr(row.city),
    trn: row.trn == null ? null : asStr(row.trn),
    balance: asNum(row.balance),
    notes: row.notes == null ? null : asStr(row.notes),
    is_active: asBool(row.is_active),
    place_of_supply_id: row.place_of_supply_id ? asStr(row.place_of_supply_id) : "",
    tax_treatment: row.tax_treatment ? asStr(row.tax_treatment) : "",
    payment_terms_days: row.payment_terms_days == null || row.payment_terms_days === "" ? null : asNum(row.payment_terms_days),
    payment_terms_label: row.payment_terms_label ? asStr(row.payment_terms_label) : "",
    credit_limit: row.credit_limit == null || row.credit_limit === "" ? null : asNum(row.credit_limit),
  };
}

export function mapItem(row: Record<string, unknown>): Item {
  return {
    id: asStr(row.id),
    code: row.code == null ? null : asStr(row.code),
    name: asStr(row.name),
    name_ar: row.name_ar == null ? null : asStr(row.name_ar),
    description: row.description == null ? null : asStr(row.description),
    sales_description: row.sales_description == null ? null : asStr(row.sales_description),
    purchase_description: row.purchase_description == null ? null : asStr(row.purchase_description),
    unit_price: asNum(row.unit_price),
    cost_price: asNum(row.cost_price),
    unit: asStr(row.unit) || "NOS",
    stock_qty: asNum(row.stock_qty),
    min_stock: asNum(row.min_stock),
    is_active: asBool(row.is_active),
    is_service: asBool(row.is_service),
    is_assembly: asBool(row.is_assembly),
    item_kind: asStr(row.item_kind) || (asBool(row.is_service) ? "SERVICE" : "INVENTORY"),
    expense_account: row.expense_account == null ? null : asStr(row.expense_account),
    item_type: asStr(row.item_type) || "BOTH",
    category_id: row.category_id == null || row.category_id === "" ? null : asStr(row.category_id),
    category_name: row.category_name == null || row.category_name === "" ? null : asStr(row.category_name),
    default_sales_unit: row.default_sales_unit == null || row.default_sales_unit === "" ? null : asStr(row.default_sales_unit),
    default_purchase_unit: row.default_purchase_unit == null || row.default_purchase_unit === "" ? null : asStr(row.default_purchase_unit),
    hsn_code: row.hsn_code ? asStr(row.hsn_code) : "",
  };
}

export async function getSettings(sql: Sql): Promise<Setting> {
  const { ensureRoundOffSchema } = await import("@/lib/round-off-schema");
  await ensureRoundOffSchema(sql);
  const rows = await sql.query<Record<string, unknown>>("select * from settings where id = 'company'");
  if (!rows[0]) throw new Error("Company settings missing");
  const setting = mapSetting(rows[0]);
  let defaultTax = Number(setting.vat_rate) || standardTaxRatePct();
  try {
    const rates = await sql.query<{ rate: number }>(
      "select rate from tax_rates where is_default = true and is_active = true order by created_at limit 1",
    );
    if (rates[0] && Number.isFinite(Number(rates[0].rate))) defaultTax = Number(rates[0].rate);
  } catch {
    /* tax rates are created with the books */
  }
  return { ...setting, default_tax_percent: defaultTax };
}

export function sameText(a: unknown, b: unknown) {
  return String(a ?? "").trim() === String(b ?? "").trim();
}

export function sameDate(a: unknown, b: unknown) {
  return asDate(a) === asDate(b);
}

export function sameMoney(a: unknown, b: unknown) {
  return money(a) === money(b);
}

const docSaveSlots = new Map<string, { chain: Promise<unknown>; last?: { at: number; value: unknown; fingerprint: string } }>();
/** How many saves are waiting or running per key (a finished key can be dropped). */
const docSaveBusy = new Map<string, number>();

const DOC_SAVE_REPLAY_MS = 2500;
/** The main PC (Fix 118) keeps these slots for days, so a finished slot is dropped once it can no longer be replayed. */
const DOC_SAVE_KEEP_MS = 60_000;

function pruneDocSaveSlots(now: number) {
  if (docSaveSlots.size < 200) return;
  for (const [key, slot] of docSaveSlots) {
    if (!docSaveBusy.has(key) && (!slot.last || now - slot.last.at > DOC_SAVE_KEEP_MS)) docSaveSlots.delete(key);
  }
}

export type DocSaveOpts = {
  /** False for a new document, so a second invoice is stored even when the total matches. */
  replay?: boolean;
  /** Same document and the same fingerprint inside 2.5s is one click. A different fingerprint is a real edit. */
  fingerprint?: string;
};

/** Serialize a save. An identical click is not posted twice. A changed edit, or a second new document, is. */
export async function withDocSave<T>(key: string, fn: () => Promise<T>, opts?: DocSaveOpts): Promise<T> {
  const replay = opts?.replay !== false;
  const fingerprint = opts?.fingerprint ?? "";
  const reusable = (last?: { at: number; value: unknown; fingerprint: string }) =>
    Boolean(replay && last && Date.now() - last.at < DOC_SAVE_REPLAY_MS && last.fingerprint === fingerprint);
  pruneDocSaveSlots(Date.now());
  let slot = docSaveSlots.get(key);
  if (reusable(slot?.last)) return slot!.last!.value as T;
  const prev = slot?.chain ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain = prev.catch(() => undefined).then(() => gate);
  slot = { chain, last: slot?.last };
  docSaveSlots.set(key, slot);
  docSaveBusy.set(key, (docSaveBusy.get(key) ?? 0) + 1);
  await prev.catch(() => undefined);
  try {
    if (reusable(slot.last)) return slot.last!.value as T;
    const value = await fn();
    slot.last = { at: Date.now(), value, fingerprint };
    return value;
  } finally {
    const left = (docSaveBusy.get(key) ?? 1) - 1;
    if (left > 0) docSaveBusy.set(key, left);
    else docSaveBusy.delete(key);
    release();
  }
}

export function isUniqueViolation(err: unknown): boolean {

  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = String(e?.code || e?.cause?.code || "");
  if (code === "23505") return true;
  const m = `${e?.message || ""} ${e?.cause?.message || ""} ${err instanceof Error ? err.message : ""}`.toLowerCase();
  return (
    m.includes("duplicate key") ||
    m.includes("unique constraint") ||
    m.includes("unique violation") ||
    m.includes("already exists")
  );
}

const NEXT_FIELDS = new Set([
  "next_invoice_no",
  "next_proforma_no",
  "next_receipt_no",
  "next_credit_note_no",
  "next_purchase_no",
  "next_purchase_order_no",
  "next_vendor_payment_no",
  "next_debit_note_no",
  "next_delivery_no",
  "next_quotation_no",
  "next_voucher_no",
  "next_jv_no",
  "next_employee_no",
  "next_advance_no",
  "next_payroll_no",
  "next_emp_payment_no",
]);

const PREFIX_FIELDS = new Set([
  "invoice_prefix",
  "proforma_prefix",
  "credit_note_prefix",
  "purchase_prefix",
  "purchase_order_prefix",
  "vendor_payment_prefix",
  "debit_note_prefix",
  "receipt_prefix",
  "quotation_prefix",
  "jv_prefix",
  "employee_prefix",
  "advance_prefix",
  "payroll_prefix",
  "emp_payment_prefix",
]);

/** Counter and prefix from the settings row itself, inside the caller's transaction. */
async function readNumberSettings(sql: Sql, nextField: string, prefixField?: string | null, lock = false) {
  if (!NEXT_FIELDS.has(nextField)) throw new Error("Invalid number field");
  if (prefixField && !PREFIX_FIELDS.has(prefixField)) throw new Error("Invalid prefix field");
  const base = ["id", nextField];
  if (prefixField) base.push(prefixField);
  const fields = [...base, "doc_number_widths", "numbering_mode", "fy_start"];
  if (nextField === "next_receipt_no" || nextField === "next_vendor_payment_no") {
    fields.push("voucher_number_skips");
  }
  // Fix 929: read through the row, so books without the column still give the other fields
  const starts = "to_jsonb(settings) ->> 'doc_number_starts' as doc_number_starts";
  const from = `from settings where id = 'company'${lock ? " for update" : ""}`;
  let row: Record<string, unknown> | undefined;
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select ${[...fields, starts].join(", ")} ${from}`,
    );
    row = rows[0];
  } catch {
    try {
      const rows = await sql.query<Record<string, unknown>>(
        `select ${[...base, "doc_number_widths", starts].join(", ")} ${from}`,
      );
      row = rows[0];
    } catch {
      const rows = await sql.query<Record<string, unknown>>(
        `select ${base.join(", ")} ${from}`,
      );
      row = rows[0];
    }
  }
  if (!row || row[nextField] === undefined) {
    throw new Error("Numbering settings are incomplete. Nothing was saved.");
  }
  return row;
}

async function loadSavedNumbers(sql: Sql, spec: DocSeqSpec): Promise<SavedNumber[]> {
  if (!/^[a-z_]+$/.test(spec.table) || !/^[a-z_]+$/.test(spec.column)) return [];
  try {
    const rows = await sql.query<{ no: string | null; saved_at: string | null; id: string | null }>(
      `select ${spec.column} as no, created_at as saved_at, id from ${spec.table}`,
    );
    return rows.map((row) => ({ no: row.no == null ? "" : String(row.no), savedAt: row.saved_at, id: row.id == null ? "" : String(row.id) }));
  } catch {
    return [];
  }
}

/** Next number for one document type. Does not reserve or advance the counter. */
export async function planDocumentNumber(
  sql: Sql,
  kindOrField: string,
  draft?: { prefix?: string; width?: unknown; atLeast?: number; legacyWidth?: number; docDate?: string; numberingMode?: string; fyStart?: string; starts?: string },
): Promise<{ no: string; next: number; warning: string; prefix: string; widthUsed: number; start: number; last: number; lastNo: string }> {
  const spec = specForKind(kindOrField) || specForNextField(kindOrField);
  if (!spec) throw new Error("Unknown document number");
  const rec = await readNumberSettings(sql, spec.nextField, spec.prefixField);
  const docDate = String(draft?.docDate || localTodayISO()).slice(0, 10);
  const rawPrefix = draft && draft.prefix != null
    ? String(draft.prefix)
    : (asStr(rec[spec.prefixField]) || spec.defaultPrefix);
  const fyStart = draft && draft.fyStart != null ? String(draft.fyStart) : asStr(rec.fy_start);
  const prefix = resolvePrefix(rawPrefix, docDate, fyStart);
  const counter = asNum(rec[spec.nextField]) || 1;
  const width = draft && "width" in draft && draft.width !== undefined ? draft.width : widthFor(rec.doc_number_widths, spec.kind);
  const saved = await loadSavedNumbers(sql, spec);
  const modeRaw = draft && draft.numberingMode != null ? String(draft.numberingMode) : asStr(rec.numbering_mode);
  const start = startNumberFor(draft?.starts ?? rec.doc_number_starts, spec.kind, prefix);
  const choice = chooseNextSequence({
    prefix,
    saved,
    counter,
    start,
    width: width as number | "auto",
    legacyWidth: draft?.legacyWidth ?? spec.legacyWidth,
    atLeast: Math.max(draft?.atLeast ?? 0, nextAfterVoucherSkip(rec.voucher_number_skips, spec.kind, prefix)),
    mode: modeRaw.toUpperCase() === "YEARLY" && YEARLY_KINDS.includes(spec.kind) ? "YEARLY" : undefined,
  });
  return { no: choice.formatted, next: choice.next, warning: choice.warning, prefix, widthUsed: choice.widthUsed, start, last: choice.last, lastNo: choice.lastNo };
}

/**
 * Insert a numbered document. On unique-number clash, reassign the next
 * free number and retry (never drop the user's lines). Counter is only
 * advanced after a successful insert, inside the caller's withTx.
 */
export async function insertRetryingDocNo<T>(
  sql: Sql,
  opts: {
    nextField: string;
    prefixField?: string | null;
    defaultPrefix: string;
    padWidth?: number;
    preferredNo?: string;
    label: string;
    maxAttempts?: number;
    docDate?: string;
  },
  insert: (docNo: string) => Promise<T>,
): Promise<{ result: T; no: string; used: number }> {
  if (!NEXT_FIELDS.has(opts.nextField)) throw new Error("Invalid number field");
  const spec = specForNextField(opts.nextField);
  const max = Math.max(30, opts.maxAttempts ?? 30);
  const padWidth = opts.padWidth ?? spec?.legacyWidth ?? 4;
  const docDate = String(opts.docDate || localTodayISO()).slice(0, 10);
  let used = 0;
  let lastErr: unknown;
  // Serialize automatic RV/PV allocation with a skip on the same company row.
  const lock = spec?.kind === "receipt" || spec?.kind === "vendorPayment";
  for (let attempt = 0; attempt < max; attempt++) {
    const rec = await readNumberSettings(sql, opts.nextField, opts.prefixField, lock);
    let next = asNum(rec[opts.nextField]) || 1;
    if (attempt > 0) next = Math.max(next, used + 1);
    const rawPrefix = opts.prefixField ? asStr(rec[opts.prefixField]) || opts.defaultPrefix : opts.defaultPrefix;
    const prefix = resolvePrefix(rawPrefix, docDate, asStr(rec.fy_start));
    const preferred = attempt === 0 ? String(opts.preferredNo || "").trim() : "";
    let no: string;
    if (spec) {
      const choice = chooseNextSequence({
        prefix,
        saved: await loadSavedNumbers(sql, spec),
        counter: asNum(rec[opts.nextField]) || 1,
        start: startNumberFor(rec.doc_number_starts, spec.kind, prefix),
        width: widthFor(rec.doc_number_widths, spec.kind),
        legacyWidth: padWidth,
        atLeast: Math.max(attempt > 0 ? used + 1 : 0, nextAfterVoucherSkip(rec.voucher_number_skips, spec.kind, prefix)),
        mode: asStr(rec.numbering_mode).toUpperCase() === "YEARLY" && YEARLY_KINDS.includes(spec.kind) ? "YEARLY" : undefined,
      });
      no = choice.formatted;
      used = choice.next;
      if (preferred) {
        const hit = suffixOf(prefix, preferred);
        const sameSlot = Boolean(hit && hit.n === choice.next);
        if (!sameSlot) no = preferred;
      }
    } else {
      no = preferred || `${prefix}${padNo(next, padWidth)}`;
      used = next;
    }
    let spMode: "sp" | "tx" = "sp";
    try {
      spMode = await beginSavepoint(sql, "sp_docno");
      const result = await insert(no);
      try {
        await releaseSavepoint(sql, "sp_docno", spMode);
      } catch {
        /* ignore */
      }
      const parsed = spec ? suffixOf(prefix, no) : null;
      const bump = Math.max(used + 1, parsed ? parsed.n + 1 : 0);
      try {
        await sql.query(`update settings set ${opts.nextField} = greatest(${opts.nextField}, $1) where id = 'company'`, [
          bump,
        ]);
      } catch {
        await sql.query(`update settings set ${opts.nextField} = $1 where id = 'company'`, [bump]);
      }
      return { result, no, used };
    } catch (err) {
      lastErr = err;
      try {
        await rollbackSavepoint(sql, "sp_docno", spMode);
      } catch {
        /* transaction may already be aborted */
      }
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`${opts.label} number is in use. Please save again.`);
}

export async function noteUsedDocNo(sql: Sql, nextField: string, prefix: string, docNo: string) {
  if (!NEXT_FIELDS.has(nextField)) return;
  const hit = suffixOf(String(prefix || ""), String(docNo || ""));
  if (!hit) return;
  const bump = hit.n + 1;
  try {
    await sql.query(`update settings set ${nextField} = greatest(${nextField}, $1) where id = 'company'`, [bump]);
  } catch {
    await sql.query(`update settings set ${nextField} = $1 where id = 'company'`, [bump]);
  }
}

export async function insertManualVoucherNo<T>(
  opts: { no: string; label: string },
  insert: (docNo: string) => Promise<T>,
): Promise<T> {
  const no = String(opts.no || "").trim();
  if (!no) throw new Error(`${opts.label} number is required.`);
  try {
    return await insert(no);
  } catch (err) {
    // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
    if (isUniqueViolation(err)) throw new Error(`This ${opts.label} number is already used.`);
    throw err;
  }
}

export async function allocateJvNo(sql: Sql): Promise<string> {
  const spec = specForNextField("next_jv_no");
  let atLeast = 0;
  let last = "";
  for (let attempt = 0; attempt < 80; attempt++) {
    const choice = await planDocumentNumber(sql, "journal", { atLeast: atLeast || undefined, legacyWidth: spec?.legacyWidth ?? 4 });
    const no = choice.no;
    last = no;
    let taken: number;
    try {
      const rows = await sql.query<{ n: number }>(
        "select count(*)::int as n from vouchers where coalesce(jv_no, '') = $1",
        [no],
      );
      taken = asNum(rows[0]?.n);
    } catch {
      taken = 0;
    }
    if (taken < 1) {
      const bump = choice.next + 1;
      try {
        await sql.query("update settings set next_jv_no = greatest(next_jv_no, $1) where id = 'company'", [bump]);
      } catch {
        await sql.query("update settings set next_jv_no = $1 where id = 'company'", [bump]);
      }
      return no;
    }
    atLeast = choice.next + 1;
  }
  throw new Error(last ? `Could not allocate a JV number after ${last}. Please save again.` : "Could not allocate a JV number. Please save again.");
}

export async function nextDocNo(
  sql: Sql,
  field: "next_invoice_no" | "next_proforma_no" | "next_receipt_no" | "next_credit_note_no" | "next_purchase_no" | "next_purchase_order_no" | "next_vendor_payment_no",
  prefixField:
    | "invoice_prefix"
    | "proforma_prefix"
    | "credit_note_prefix"
    | "purchase_prefix"
    | "purchase_order_prefix"
    | "vendor_payment_prefix"
    | "receipt_prefix"
    | null,
  fallbackPrefix: string,
  width = 4,
): Promise<{ no: string; next: number; prefix: string }> {
  const spec = specForNextField(field);
  if (spec) {
    const planned = await planDocumentNumber(sql, spec.kind, {
      prefix: undefined,
      legacyWidth: width,
    });
    if (prefixField && planned.prefix) return { no: planned.no, next: planned.next, prefix: planned.prefix };
    return { no: planned.no, next: planned.next, prefix: planned.prefix || fallbackPrefix };
  }
  const s = await getSettings(sql);
  const next = asNum((s as unknown as Record<string, unknown>)[field]) || 1;
  const prefix = prefixField ? asStr((s as unknown as Record<string, unknown>)[prefixField]) || fallbackPrefix : fallbackPrefix;
  return { no: `${prefix}${padNo(next, width)}`, next, prefix };
}

export function lineRows(items: Array<{
  itemId?: string | null;
  description: string;
  extraDesc?: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
  jobId?: string | null;
  taxRateId?: string | null;
  lineId?: string | null;
  id?: string | null;
  incomeAccount?: string | null;
  incomeSource?: string | null;
  incomeExplicit?: boolean;
  unitCode?: string | null;
  unit?: string | null;
  /** Fix 487: the rate INCLUDING VAT typed with the incl. VAT tick (sales documents); null / absent = an ordinary line. */
  unitPriceIncl?: number | string | null;
  /** Fix 650: why the line's tax code was changed by hand (General companies). */
  taxNote?: string | null;
}>) {
  return items
    .filter((i) => (i.description || "").trim())
    .map((i, idx) => {
      const quantity = asNum(i.quantity);
      const unitPrice = asNum(i.unitPrice);
      if (!(quantity > 0)) throw new Error("Quantity must be greater than zero");
      if (unitPrice < -0.0001) throw new Error("Price cannot be negative");
      const amount = money(quantity * unitPrice);
      if (amount < -0.0001) throw new Error("Line amount cannot be negative");
      const hasIncl = i.unitPriceIncl !== null && i.unitPriceIncl !== undefined && i.unitPriceIncl !== "";
      const unitPriceIncl = hasIncl ? inclRateOf(i.unitPriceIncl) : null;
      if (hasIncl && unitPriceIncl === null) throw new Error("Price cannot be negative");
      return {
        id: String(i.lineId || i.id || ""),
        itemId: i.itemId || null,
        description: i.description.trim(),
        // Fix 233: keep line breaks and a leading new line (prints the extra under the item)
        extraDesc: normalizeExtra(i.extraDesc) || null,
        quantity,
        unitPrice,
        amount,
        vatAmount: asNum(i.vatAmount),
        sort: idx,
        jobId: i.jobId ? String(i.jobId) : "",
        taxRateId: i.taxRateId ? String(i.taxRateId) : "",
        taxName: "",
        taxPercent: 0,
        incomeAccount: i.incomeAccount ? String(i.incomeAccount) : "",
        incomeSource: i.incomeSource ? String(i.incomeSource) : "",
        incomeExplicit: i.incomeExplicit === true,
        unitCode: String(i.unitCode || i.unit || "").trim(),
        unitPriceIncl,
        taxNote: String(i.taxNote || "").trim().slice(0, 120),
      };
    });
}

export { asBool, asDate, asNum, asStr };

