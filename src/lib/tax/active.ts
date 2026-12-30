/**
 * Reads the open company's tax rules and currency decimals from its books and makes them active in this window.
 * Called by appSql() before any server function runs; once per set of books (a restore opens a new SQL object and
 * reads again, a company switch reloads the window). Old books with no regime are read as the default regime.
 */
import type { Sql } from "../db.ts";
import { setCompanyCurrency } from "../amount-format.ts";
import { setCurrencyDisplay } from "../currency-display.ts";
import { setActiveReportDesign } from "../report-design.ts";
import { knownCurrency } from "../currency.ts";
import { setMoneyDecimals } from "../money.ts";
import { setInclRate2dp } from "../incl-vat.ts";
import { setActiveRegime, setGeneralTax, setLineVatChoice } from "./meta.ts";
import { GENERAL_TAX_DEFAULT, parseGeneralTax } from "./packs/gen/profile.ts";
import { profileFromSettings, readCompanyProfile } from "./profile.ts";
import { sqlScope } from "../schema-ready.ts";

let primedFor: object | null = null;

/**
 * Fix 409 / Fix 481: the Developer switch for UAE per-line VAT (settings.vat_line_rounding; null = off). Read through to_jsonb so books
 * from before the column read as not set, and the query never fails (nothing is left unusable).
 */
export async function readLineVatChoice(sql: Sql): Promise<boolean | null> {
  try {
    const rows = await sql.query<{ v: unknown }>("select to_jsonb(s) -> 'vat_line_rounding' as v from settings s where id = 'company'");
    const v = rows[0]?.v;
    return v === true || v === "true" ? true : v === false || v === "false" ? false : null;
  } catch {
    return null;
  }
}

/** Fix 639: the tax setup of a General company (settings.general_tax). Other regimes, and books without the column, read the default. */
export async function readGeneralTax(sql: Sql, regime: string) {
  if (regime !== "GEN") return { ...GENERAL_TAX_DEFAULT };
  try {
    const rows = await sql.query<{ v: unknown }>("select to_jsonb(s) ->> 'general_tax' as v from settings s where id = 'company'");
    return parseGeneralTax(rows[0]?.v);
  } catch {
    return { ...GENERAL_TAX_DEFAULT };
  }
}

export async function primeActiveRegime(sql: Sql): Promise<void> {
  // Fix 409: the VAT rounding switch can be changed from outside this window (licence admin, Developer on another PC), so it is
  // read on every action (one small query); the rest only once per set of books.
  if (primedFor === sqlScope(sql)) {
    setLineVatChoice(await readLineVatChoice(sql));
    return;
  }
  const profile = await readCompanyProfile(sql);
  setActiveRegime(profile.regime);
  setGeneralTax(await readGeneralTax(sql, profile.regime));
  setMoneyDecimals(profile.currencyDecimals);
  setCompanyCurrency(knownCurrency(profile.currency) ?? "");
  setLineVatChoice(await readLineVatChoice(sql));
  try {
    const row = (await sql.query<Record<string, unknown>>("select currency, currency_symbol, currency_symbols_on, currency_totals_only, currency_symbol_scale from settings where id = 'company'"))[0];
    setCurrencyDisplay(row ? {
      showSymbols: row.currency_symbols_on !== false,
      totalsOnly: row.currency_totals_only === true,
      scalePct: Number(row.currency_symbol_scale),
      symbol: String(row.currency_symbol ?? ""),
      currency: String(row.currency ?? ""),
    } : null);
  } catch {
    setCurrencyDisplay(null);
  }
  primedFor = sqlScope(sql);
}

/**
 * Fix 179: a window whose actions run on the main PC never calls appSql(), so nothing made its own tax rules, currency and decimals
 * follow the open company (an India company showed AED and VAT). The settings the window already reads (getMe) now set them.
 */
export function applyWindowProfile(settings: Record<string, unknown> | null | undefined): void {
  if (!settings || typeof settings !== "object") return;
  const profile = profileFromSettings(settings);
  setActiveRegime(profile.regime);
  setGeneralTax(profile.regime === "GEN" ? parseGeneralTax(settings.general_tax) : { ...GENERAL_TAX_DEFAULT });
  setMoneyDecimals(profile.currencyDecimals);
  setCompanyCurrency(knownCurrency(profile.currency) ?? "");
  setLineVatChoice(settings.vat_line_rounding);
  // Fix 742: the company's report design (print, PDF, preview and Excel read it)
  setActiveReportDesign(settings.report_design);
  // Fix 411: incl. VAT rate to 2 decimals (null = On); only the forms convert a typed incl. VAT price
  setInclRate2dp(settings.incl_vat_rate_2dp);
  setCurrencyDisplay({
    showSymbols: settings.currency_symbols_on !== false,
    totalsOnly: settings.currency_totals_only === true,
    scalePct: Number(settings.currency_symbol_scale),
    symbol: String(settings.currency_symbol ?? ""),
    currency: String(settings.currency ?? ""),
  });
}

/** For tests: forget which books were read. */
export function resetActiveRegimeCache(): void {
  primedFor = null;
}
