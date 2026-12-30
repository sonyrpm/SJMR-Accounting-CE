/**
 * Country of a books backup, and the rule that a backup is restored only into a company of the same country.
 * The header (country_code, tax_regime, pack_version) is written into every backup. A backup without a header
 * (made before S9) is read from its settings row, and when that has no country either it is a default-country backup.
 * There is no "restore anyway": a different country is always refused.
 */
import { DEFAULT_REGIME, PACK_META, normalizeRegime } from "./meta.ts";

/** Fix 644: `jurisdiction` = the 2-letter country a General company chose (its pack is the same "GEN" for every country). */
export type CountryRef = { code: string; regime: string; jurisdiction?: string };

export type BackupHeader = { country_code: string; tax_regime: string; pack_version: string; jurisdiction?: string };

type BackupLike = {
  country_code?: unknown;
  tax_regime?: unknown;
  jurisdiction?: unknown;
  tables?: { settings?: Array<Record<string, unknown>> };
};

const clean = (v: unknown) => String(v ?? "").trim().toUpperCase();

/** Fix 644: the country a General company chose, from its settings row (general_tax JSON); "" when none is saved. */
export function generalJurisdictionOf(row: Record<string, unknown> | null | undefined): string {
  if (clean(row?.tax_regime) !== "GEN") return "";
  try {
    const setup = JSON.parse(String(row?.general_tax || "{}")) as Record<string, unknown>;
    const code = clean(setup?.countryCode);
    return /^[A-Z]{2}$/.test(code) ? code : "";
  } catch {
    return "";
  }
}

/** Header for a new backup, from the open company's country and tax rules. */
export function backupHeaderFor(country: CountryRef): BackupHeader {
  const regime = normalizeRegime(country.regime);
  const jurisdiction = clean(country.jurisdiction);
  return { country_code: clean(country.code) || regime, tax_regime: regime, pack_version: PACK_META[regime]?.version ?? "", ...(jurisdiction ? { jurisdiction } : {}) };
}

/** The country a backup belongs to: its header, else its settings row, else the default country. */
export function backupCountryOf(file: BackupLike | null | undefined): CountryRef & { declared: boolean } {
  const headerCode = clean(file?.country_code);
  const headerRegime = clean(file?.tax_regime);
  const rows = file?.tables?.settings || [];
  const row = rows.find((r) => r?.id === "company") || rows[0];
  // Fix 644: a General backup names its country (header, else the settings row); older ones may not
  const jurisdiction = clean(file?.jurisdiction) || generalJurisdictionOf(row);
  const withJ = jurisdiction ? { jurisdiction } : {};
  if (headerCode || headerRegime) {
    const regime = headerRegime || headerCode;
    return { code: headerCode || regime, regime, declared: true, ...withJ };
  }
  const code = clean(row?.country_code);
  const regime = clean(row?.tax_regime);
  if (code || regime) return { code: code || regime, regime: regime || code, declared: true, ...withJ };
  return { code: DEFAULT_REGIME, regime: DEFAULT_REGIME, declared: false };
}

export const BACKUP_COUNTRY_REFUSED = "This backup cannot be restored into this company: it belongs to a company in a different country.";

/** Throws when the backup's country or tax rules differ from the company it would replace. Nothing is changed. */
export function assertBackupCountry(file: BackupLike | null | undefined, open: CountryRef): void {
  const from = backupCountryOf(file);
  const into = { code: clean(open.code) || DEFAULT_REGIME, regime: clean(open.regime) || DEFAULT_REGIME };
  if (from.code !== into.code || from.regime !== into.regime) {
    throw new Error(`${BACKUP_COUNTRY_REFUSED} Backup: ${from.code} (${from.regime}). This company: ${into.code} (${into.regime}).`);
  }
  // Fix 644: two General companies of different countries are different countries; known on both sides only (older backups pass)
  const a = clean(from.jurisdiction);
  const b = clean(open.jurisdiction);
  if (into.regime === "GEN" && a && b && a !== b) {
    throw new Error(`${BACKUP_COUNTRY_REFUSED} Backup: General (${a}). This company: General (${b}).`);
  }
}
