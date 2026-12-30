/**
 * Which country / tax regime / currency precision a company's books belong to.
 * Read only. Empty columns (old books, old backups) mean the default regime, the same rule as everywhere else.
 */
import type { Sql } from "../db.ts";
import { PACK_META, countryChoice, normalizeRegime, type CountryChoice } from "./meta.ts";

export type CompanyTaxProfile = {
  countryCode: string;
  regime: string;
  regimeName: string;
  packVersion: string;
  /** false when the books name a regime this version does not contain. */
  packKnown: boolean;
  currency: string;
  currencyDecimals: number;
  /** true when the books themselves carry the country (false = read through the default). */
  stored: boolean;
};

const DECIMALS = [0, 2, 3];

export function normalizeDecimals(value: unknown): number {
  if (value === null || value === undefined || value === "") return 2;
  const n = Number(value);
  return Number.isInteger(n) && DECIMALS.includes(n) ? n : 2;
}

export function profileFromSettings(row: Record<string, unknown> | undefined): CompanyTaxProfile {
  const regime = normalizeRegime(row?.tax_regime);
  const country = String(row?.country_code ?? "").trim().toUpperCase();
  const meta = PACK_META[regime];
  return {
    countryCode: country || regime,
    regime,
    regimeName: meta?.name ?? regime,
    packVersion: meta?.version ?? "",
    packKnown: Boolean(meta),
    currency: String(row?.currency ?? "").trim(),
    currencyDecimals: normalizeDecimals(row?.currency_decimals),
    stored: Boolean(country),
  };
}

/** The tax regime saved in the books; empty (old books, a company whose country is not written yet, no column) is the default regime. */
export async function readSavedRegime(sql: Sql): Promise<string> {
  try {
    const rows = await sql.query<{ tax_regime: string | null }>("select tax_regime from settings where id = 'company'");
    return String(rows[0]?.tax_regime || "");
  } catch {
    return "";
  }
}

/** Select only. Books made before the columns existed answer with the defaults. */
export async function readCompanyProfile(sql: Sql): Promise<CompanyTaxProfile> {
  let row: Record<string, unknown> | undefined;
  try {
    row = (await sql.query<Record<string, unknown>>("select country_code, tax_regime, currency, currency_decimals from settings where id = 'company'"))[0];
  } catch {
    try {
      row = (await sql.query<Record<string, unknown>>("select currency from settings where id = 'company'"))[0];
    } catch {
      row = undefined;
    }
  }
  return profileFromSettings(row);
}

/**
 * Writes the country, tax rules, currency and decimals of a company, once. The statement only matches a company whose
 * country is still empty, so a company that already has one is never changed by this (the country lock).
 * Returns true when the books were changed.
 */
export async function writeCountryOnce(sql: Sql, choice: Omit<CountryChoice, "preview">): Promise<boolean> {
  const rows = await sql.query<{ country_code: string }>(
    "update settings set country_code = $1, tax_regime = $2, currency = $3, currency_decimals = $4 where id = 'company' and country_code = '' returning country_code",
    [choice.code, choice.regime, choice.currency, choice.currencyDecimals],
  );
  return rows.length > 0;
}

/** First-run books: the default country, written once. Never throws: the books open without it (read as the default). */
export async function writeDefaultCountryOnce(sql: Sql): Promise<void> {
  const choice = countryChoice("");
  if (!choice) return;
  try {
    await writeCountryOnce(sql, choice);
  } catch {
    /* the column arrives with schema repair; empty is read as the default country */
  }
}

export const COUNTRY_LOCKED = "The country and tax rules of a company are fixed when it is created and cannot be changed.";

const LOCKED_KEYS = ["country_code", "tax_regime", "currency_decimals"] as const;

/**
 * Settings save: a request may repeat the values the books already have, but not change them once the country is set.
 * `current` is the settings row as stored; an empty country_code means it was never chosen (old books are read as the default).
 */
export function assertCountryUnchanged(current: Record<string, unknown> | undefined, incoming: Record<string, unknown>): void {
  const stored = String(current?.country_code ?? "").trim();
  if (!stored) return;
  for (const key of LOCKED_KEYS) {
    if (!(key in incoming)) continue;
    const next = incoming[key];
    const now = current?.[key];
    const same = key === "currency_decimals" ? Number(next) === Number(now) : String(next ?? "").trim().toUpperCase() === String(now ?? "").trim().toUpperCase();
    if (!same) throw new Error(COUNTRY_LOCKED);
  }
}
