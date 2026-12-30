/**
 * Fix 678: Settings saves only what the user changed.
 *
 * Before, "Save settings" sent every setting loaded when the screen opened. A save on Company Profile could then put back
 * an older invoice design, logo or prefix that another window or office PC had changed in the meantime.
 */
/** Developer-only switches: never sent from the company Settings screen. */
export const NEVER_FROM_SETTINGS_SCREEN = new Set(["module_flags", "export_admin_flags", "coh_enabled"]);

export const COH_SETTING_KEYS = ["coh_xlsx_path", "coh_cash_sheet", "coh_pdc_sheet", "coh_target_type", "coh_cash_table", "coh_pdc_table", "coh_layout", "coh_options"] as const;

/** Keys the server checks together. */
const COH_WORKBOOK_KEYS = ["coh_xlsx_path", "coh_cash_sheet", "coh_pdc_sheet", "coh_target_type", "coh_cash_table", "coh_pdc_table"];
const COMPANY_TAX_KEYS = ["vat_trn", "state_code", "legal_name"];
const PDF_KEYS = ["pdf_root_folder", "invoice_pdf_folder"];
const PREFIX_KEYS = [
  "invoice_prefix", "proforma_prefix", "credit_note_prefix", "debit_note_prefix", "purchase_prefix", "purchase_order_prefix", "receipt_prefix",
  "vendor_payment_prefix", "quotation_prefix", "jv_prefix", "advance_prefix", "payroll_prefix", "emp_payment_prefix", "employee_prefix",
];

/**
 * Fix 927: which changed settings are saved together. Everything saves on its own, so one refused value never holds the others,
 * except where the server checks values together: the COH workbook, the company tax number with its state, the PDF folder, and a
 * change of the numbering system with the prefixes it needs.
 */
export function settingsBatches(dirty: string[]): string[][] {
  const together = [COH_WORKBOOK_KEYS, COMPANY_TAX_KEYS, PDF_KEYS, ...(dirty.includes("numbering_mode") ? [["numbering_mode", ...PREFIX_KEYS]] : [])];
  const out: string[][] = [];
  const rest = new Set(dirty);
  for (const group of together) {
    const found = group.filter((key) => rest.has(key));
    if (!found.length) continue;
    out.push(found);
    for (const key of found) rest.delete(key);
  }
  return [...out, ...[...rest].map((key) => [key])];
}

/** What one save sends: its settings, plus the values the server needs beside them for its check. */
export function settingsSavePayload(keys: string[], values: Record<string, unknown>, opts: { cohAllowed: boolean }): Record<string, unknown> {
  const all = new Set(keys);
  if (keys.some((key) => COH_WORKBOOK_KEYS.includes(key))) for (const key of [...COH_WORKBOOK_KEYS, "cash_accounts"]) all.add(key);
  if (values.numbering_mode && keys.some((key) => PREFIX_KEYS.includes(key))) all.add("numbering_mode"); // Yearly needs {FY} in the prefix
  for (const key of NEVER_FROM_SETTINGS_SCREEN) all.delete(key);
  if (!opts.cohAllowed) for (const key of COH_SETTING_KEYS) all.delete(key);
  const data: Record<string, unknown> = {};
  for (const key of all) if (key in values) data[key] = values[key] ?? null;
  return data;
}

/** True when the payload holds a key that the COH Excel check reads. */
export function touchesCohCheck(data: Record<string, unknown>): boolean {
  return [...COH_WORKBOOK_KEYS, "cash_accounts", "pdc_alert_days"].some((key) => key in data);
}

/**
 * Keys that another screen also edits (company images, discount, PDF and Tally switches). A screen that saves a whole block
 * sends them only when it really changed them, so it never puts back an older value saved elsewhere.
 */
export function dropUnchangedShared<T extends Record<string, unknown>>(
  payload: T,
  baseline: Record<string, unknown> | null | undefined,
  shared: readonly string[],
): Partial<T> {
  const out: Record<string, unknown> = { ...payload };
  for (const key of shared) {
    if (!(key in out)) continue;
    const before = baseline ? baseline[key] : undefined;
    if (sameSettingValue(out[key], before)) delete out[key];
  }
  return out as Partial<T>;
}

/** null, undefined and "" count as the same empty value; everything else compares as text. */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v == null || v === "" ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return norm(a) === norm(b);
}

/** Fix 681: Invoice Design asks before its save switches on the company's Place of supply (only with "One design home" on). */
export function placeOfSupplyNeedsAsk(homeOn: boolean, designShowsPlace: boolean, companyPlaceOn: boolean): boolean {
  return homeOn && designShowsPlace && !companyPlaceOn;
}

/**
 * Fix 683: stale-edit check. `base` holds the values the screen showed when the user started (for the keys it sends), `current`
 * the row in the books now, `next` what the save writes. A key is stale when the books changed it since (current differs from
 * base) to something other than what this save writes. Clearing a previously populated field also counts as a change.
 */
export function staleSettingKeys(
  base: Record<string, unknown>,
  current: Record<string, unknown> | null | undefined,
  next: Record<string, unknown>,
): string[] {
  if (!current) return [];
  const same = (a: unknown, b: unknown) => {
    if (sameSettingValue(a, b)) return true;
    if (typeof a !== "number" && typeof b !== "number") return false;
    const na = typeof a === "number" || (typeof a === "string" && a.trim() !== "") ? Number(a) : NaN;
    const nb = typeof b === "number" || (typeof b === "string" && b.trim() !== "") ? Number(b) : NaN;
    return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
  };
  const stale: string[] = [];
  for (const key of Object.keys(base)) {
    if (!(key in next)) continue;
    const now = current[key];
    if (!(key in current)) continue;
    if (same(now, base[key]) || same(now, next[key])) continue;
    stale.push(key);
  }
  return stale.sort();
}

/** The base values the Settings screen sends with a save: what it loaded for each key it writes. */
export function settingsSaveBase(loaded: Record<string, unknown> | null | undefined, data: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  if (!loaded) return base;
  for (const key of Object.keys(data)) if (key in loaded) base[key] = loaded[key] ?? null;
  return base;
}
