/**
 * The currency choices of a company: currency, the symbol printed on invoices and the decimals printed on invoices.
 * Chosen when the company is created and changeable in Settings. They only decide how documents look and read; the
 * accounting decimals (settings.currency_decimals) are fixed when the company is created and are not touched here.
 */
import type { Sql } from "./db.ts";
import { knownCurrency, symbolOption, TEXT_SYMBOL } from "./currency.ts";

export type CurrencyChoice = {
  /** Currency code, or "" for the country's own currency. */
  currency?: string;
  /** Stored symbol token (image path, `none`, `text:<symbol>`), or "" for the country's default mark. */
  currencySymbol?: string;
  /** "" = the books' decimals, else 0 to 3. */
  invoiceDecimals?: string | number | null;
};

export type CheckedCurrencyChoice = { ok: true; currency: string; symbol: string; decimals: number | null } | { ok: false; error: string };

export function checkCurrencyChoice(input: CurrencyChoice): CheckedCurrencyChoice {
  const currencyText = String(input.currency ?? "").trim();
  const currency = currencyText ? knownCurrency(currencyText) : "";
  if (currency === undefined) return { ok: false, error: "This currency is not in the program's currency list." };
  const symbol = String(input.currencySymbol ?? "").trim();
  if (symbol && !symbolOption(symbol) && !symbol.startsWith(TEXT_SYMBOL)) return { ok: false, error: "This currency symbol is not in the list." };
  const raw = input.invoiceDecimals;
  let decimals: number | null = null;
  if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 3) return { ok: false, error: "Decimal places on invoices must be 0, 1, 2 or 3." };
    decimals = n;
  }
  return { ok: true, currency: currency || "", symbol, decimals };
}

/** Writes the choices of a new company (only what was chosen; an empty choice keeps the country's default). */
export async function writeCurrencyChoice(sql: Sql, choice: CurrencyChoice): Promise<void> {
  const checked = checkCurrencyChoice(choice);
  if (!checked.ok) throw new Error(checked.error);
  const sets: string[] = [];
  const params: unknown[] = [];
  if (checked.currency) {
    params.push(checked.currency);
    sets.push(`currency = $${params.length}`);
  }
  if (checked.symbol) {
    params.push(checked.symbol);
    sets.push(`currency_symbol = $${params.length}`);
  }
  if (checked.decimals !== null) {
    await sql.query("alter table settings add column if not exists invoice_decimals integer").catch(() => undefined);
    params.push(checked.decimals);
    sets.push(`invoice_decimals = $${params.length}`);
  }
  if (!sets.length) return;
  await sql.query(`update settings set ${sets.join(", ")} where id = 'company'`, params);
}
