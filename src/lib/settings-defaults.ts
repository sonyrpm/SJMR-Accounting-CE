/**
 * Fix 684: "Reset section to defaults" for Settings.
 *
 * The defaults are what a new company gets: the database column default (the same default the company row is created with, read from
 * the live database) unless applyNewCompanyDefaults (src/lib/ensure-auth.ts) sets the value on creation, which NEW_COMPANY_OVERRIDES
 * mirrors (a test keeps the two equal). Nothing here invents a value.
 *
 * Only preference-type fields are listed. Never listed: company identity, tax numbers, tax rules and e-invoicing, bank details,
 * logos / stamps / signatures, PINs and passwords, numbering counters and prefixes, and file links to the books' Excel.
 */
import { SECRET_SETTING_KEY } from "./settings-audit";
import { sameSettingValue } from "./settings-save";

export type ResetField = { key: string; label: string; kind: "bool" | "int" | "text" };
export type ResetSection = { id: string; label: string; fields: ResetField[] };

/** Values applyNewCompanyDefaults writes when a company is created (keep equal to ensure-auth.ts; a test checks it). */
export const NEW_COMPANY_OVERRIDES: Record<string, boolean | number | string> = {
  allow_manual_item_code: false,
  negative_stock_warn: true,
  negative_stock_block: false,
  price_memory_enabled: true,
  ui_new_window_browser: false,
  ui_new_window_electron: false,
  ui_scroll_browser: false,
  ui_scroll_electron: false,
  ui_hscroll_browser: false,
  ui_hscroll_electron: false,
};

export const RESET_SECTIONS: ResetSection[] = [
  { id: "sales", label: "Sales & purchases", fields: [{ key: "purchase_edit_lock", label: "Lock purchase bills after saving", kind: "bool" }] },
  {
    id: "inventory",
    label: "Stock & items",
    fields: [
      { key: "price_memory_enabled", label: "Remember last prices", kind: "bool" },
      { key: "negative_stock_warn", label: "Warn on negative stock", kind: "bool" },
      { key: "negative_stock_block", label: "Block negative stock", kind: "bool" },
      { key: "allow_manual_item_code", label: "Allow typing an item code", kind: "bool" },
      { key: "smart_item_lists", label: "Smart item lists", kind: "bool" },
    ],
  },
  { id: "jobs", label: "Job work", fields: [{ key: "job_work_enabled", label: "Enable Job Work", kind: "bool" }] },
  {
    id: "pdf",
    label: "Print & PDF",
    fields: [
      { key: "invoice_pdf_folder", label: "Invoice PDF folder", kind: "text" },
      { key: "pdf_root_folder", label: "PDF root folder", kind: "text" },
    ],
  },
  {
    id: "design",
    label: "Titles & bank details (invoice titles)",
    fields: [
      { key: "invoice_title_en", label: "Invoice title (English)", kind: "text" },
      { key: "invoice_title_ar", label: "Invoice title (Arabic)", kind: "text" },
    ],
  },
  {
    id: "ui",
    label: "Display (whole company)",
    fields: [
      { key: "ui_new_window_browser", label: "Open new windows (browser)", kind: "bool" },
      { key: "ui_new_window_electron", label: "Open new windows (desktop)", kind: "bool" },
      { key: "ui_scroll_browser", label: "Scroll (browser)", kind: "bool" },
      { key: "ui_scroll_electron", label: "Scroll (desktop)", kind: "bool" },
      { key: "ui_hscroll_browser", label: "Side scroll (browser)", kind: "bool" },
      { key: "ui_hscroll_electron", label: "Side scroll (desktop)", kind: "bool" },
      { key: "ui_save_delay_sec", label: "Save delay (seconds)", kind: "int" },
    ],
  },
];

/** Sections with no reset, and the plain reason shown instead of the button. */
export const NO_RESET_REASON: Record<string, string> = {
  "petty-cash": "Petty cash approvals and payment numbering are managed in Petty Cash settings. Resetting them could disrupt existing controls or voucher numbering.",
  company: "Company identity, tax number, logo, stamp and signature are never reset.",
  tax: "Tax rules affect accounting and invoices, so they are never reset here.",
  einvoicing: "E-invoicing registration, providers and bank (IBAN) details are never reset here.",
  currency: "Currency and financial year affect every document, so they are never reset.",
  numbering: "Document numbers and prefixes must continue from your existing books, so they are never reset.",
  modules: "Manufacturing keeps its own settings and is never reset here.",
  system: "System details are never reset.",
  staff: "Leave and gratuity rules have their own button Back to the start values.",
  "report-design": "The report design has its own Standard design button.",
};

export function resetSection(id: string): ResetSection | null {
  return RESET_SECTIONS.find((s) => s.id === id) ?? null;
}

/** Reads a Postgres column default such as `true`, `10`, `''::text`, `'TAX INVOICE'::text`, `NULL::text`. Anything else: undefined. */
export function parseColumnDefault(expr: string | null | undefined): boolean | number | string | null | undefined {
  if (expr == null) return null;
  const text = String(expr).trim().replace(/::[a-z_ ]+(\[\])?$/i, "").trim();
  if (/^null$/i.test(text)) return null;
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const quoted = /^'((?:[^']|'')*)'$/.exec(text);
  if (quoted) return quoted[1].replace(/''/g, "'");
  return undefined;
}

export type ResetChange = { key: string; label: string; from: unknown; to: unknown };

/**
 * What resetting a section would write: the default of every field that differs from the current value.
 * `columnDefaults` maps column name to the database's default expression. A field with no known default is left out and reported in `skipped`.
 */
export function resetPlan(
  sectionId: string,
  current: Record<string, unknown>,
  columnDefaults: Record<string, string | null | undefined>,
): { section: ResetSection | null; changes: ResetChange[]; unchanged: number; skipped: string[] } {
  const section = resetSection(sectionId);
  if (!section) return { section: null, changes: [], unchanged: 0, skipped: [] };
  const changes: ResetChange[] = [];
  const skipped: string[] = [];
  let unchanged = 0;
  for (const f of section.fields) {
    if (SECRET_SETTING_KEY.test(f.key)) continue; // never reset anything secret-like
    let target: boolean | number | string | null | undefined;
    if (f.key in NEW_COMPANY_OVERRIDES) target = NEW_COMPANY_OVERRIDES[f.key];
    else if (f.key in columnDefaults) target = parseColumnDefault(columnDefaults[f.key]);
    else target = undefined;
    // the save path stores a typed value; null cannot be written for these, so an empty default is skipped
    if (target === undefined || target === null || (f.kind === "bool" && typeof target !== "boolean") || (f.kind === "int" && typeof target !== "number")) {
      skipped.push(f.key);
      continue;
    }
    const from = current[f.key] ?? null;
    if (sameSettingValue(from, target) || (f.kind === "int" && Number(from) === Number(target))) unchanged += 1;
    else changes.push({ key: f.key, label: f.label, from, to: target });
  }
  return { section, changes, unchanged, skipped };
}
