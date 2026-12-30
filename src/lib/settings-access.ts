/**
 * Fix 688: which Settings keys are tax / e-invoicing settings (they need the "Settings: tax & e-invoicing" tick, Fix 686),
 * and which of the keys a save sends really change them. A save that only repeats the current value never needs the tick,
 * so editing company details is not blocked by the linked group the screen sends with it.
 */
export const TAX_SETTING_KEYS: ReadonlySet<string> = new Set([
  "vat_rate", "vat_trn", "state_code", "legal_name", "trade_license_no", "trade_license_type", "trade_license_authority",
  "place_of_supply", "itc_blocked_enabled", "rc_debit_pair", "general_tax", "general_arabic", "tax_treatment", "tax_regime", "country_code",
  "gst_einvoice_applicable", "gst_export_enabled", "gst_hsn_min_digits", "gst_sez_same_state", "gst_doc_extras",
  "small_balance_settle", "small_balance_limit", "round_off_policy",
]);

export function isTaxSettingKey(key: string): boolean {
  return TAX_SETTING_KEYS.has(key) || key.startsWith("einvoice_");
}

const asText = (v: unknown) => (v == null || v === "" ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
function sameValue(a: unknown, b: unknown): boolean {
  if (asText(a) === asText(b)) return true;
  // an unset flag is off
  if ((a === false && asText(b) === "") || (b === false && asText(a) === "")) return true;
  if (typeof a !== "number" && typeof b !== "number") return false;
  const na = Number(asText(a)), nb = Number(asText(b));
  return asText(a) !== "" && asText(b) !== "" && Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}

/** The tax / e-invoicing keys in `data` whose value differs from the books now (`current` = settings as the screen reads them, `raw` = the stored row). */
export function changedTaxKeys(data: Record<string, unknown>, current: Record<string, unknown> | null | undefined, raw?: Record<string, unknown> | null): string[] {
  const out: string[] = [];
  for (const key of Object.keys(data)) {
    if (!isTaxSettingKey(key)) continue;
    const now = current && key in current ? current[key] : raw ? raw[key] : undefined;
    if (!sameValue(data[key], now)) out.push(key);
  }
  return out.sort();
}
