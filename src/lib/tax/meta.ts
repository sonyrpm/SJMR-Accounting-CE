/**
 * Light facts of each bundled tax pack (no imports, no engine). Posting and import code read tax account roles
 * from here (through accounts.ts) so it stays free of the calculation code. New countries add a line.
 */
import { AE_META } from "./packs/ae/meta.ts";
import { IN_META } from "./packs/in/meta.ts";
import { GEN_META, generalTax } from "./packs/gen/meta.ts";

export { generalTax, setGeneralTax } from "./packs/gen/meta.ts";

export type PackMeta = {
  id: string;
  version: string;
  name: string;
  /** Country the pack is for, its currency and how many decimals that currency uses (0, 2 or 3). */
  country: string;
  countryName: string;
  currency: string;
  currencyDecimals: number;
  accounts: { output: string; input: string };
  /** Packs whose tax has several components (India: CGST, SGST, UTGST, IGST) name each component's accounts here. */
  components?: Record<string, { output: string; input: string }>;
  /** Fix 640: more tax accounts besides the two main ones (the parts of a General company's tax), for control-account lists. */
  partAccounts?: { output: string; input: string }[];
  standardRatePct: number;
  /** What the tax is called on screens and prints ("VAT", "GST"; a General company names its own). */
  taxName?: string;
  /** What the company and party tax number is called ("TRN", "GSTIN"). */
  taxIdLabel: string;
  /** Fix 830: a tax number written only in digits has this many (UAE TRN 15); absent = no length rule. Used by the party import. */
  taxIdDigits?: number;
  /** true: customers, suppliers and the company carry a state, and the tax number must agree with it. */
  partyState: boolean;
  /** Label of the item tax code field ("HSN / SAC"), empty when the pack has none. */
  itemTaxCodeLabel: string;
  /** true: registered, but only the Developer is offered it on the Country step until the pack is released. */
  preview: boolean;
  /** Fix 408 / Fix 481: the pack supports the per-line VAT switch (UAE). Default Off = per rate on the summed lines; explicit On = per line. */
  lineVat?: boolean;
  /** false: the pack is registered but its tax documents are not released; posting documents are refused (tax/released.ts). */
  documents: boolean;
  /** Fix 405: tax treatments a customer or supplier can have (codes as Zoho Books uses them); absent = the pack has none. */
  partyTreatments?: readonly { code: string; label: string }[];
};

export const PACK_META: Record<string, PackMeta> = { AE: AE_META, IN: IN_META, GEN: GEN_META };

/** Fix 639: a General company whose setup says it has no tax. Every document of it is saved with no tax. */
export function noTaxCompany(code: unknown = ""): boolean {
  return resolveRegime(code) === "GEN" && !generalTax().taxOn;
}

/** What the tax of a regime is called (VAT for an unknown regime, so a screen never fails on a label). */
export function taxNameOf(code: unknown = ""): string {
  return PACK_META[resolveRegime(code)]?.taxName || "VAT";
}

export const DEFAULT_REGIME = "AE";

/** Old books have no regime saved: they are UAE books. */
export function normalizeRegime(code: unknown): string {
  const c = String(code ?? "").trim().toUpperCase();
  return c || DEFAULT_REGIME;
}

/**
 * The tax rules of the company that is open in this window. Set once when the books open (see active.ts); a company
 * switch reloads the window, so it never carries over. Code that is not told a regime uses this one.
 */
let activeRegimeId = DEFAULT_REGIME;

export function setActiveRegime(code: unknown): void {
  activeRegimeId = normalizeRegime(code);
}

export function activeRegime(): string {
  return activeRegimeId;
}

/**
 * Fix 409 / Fix 481: the company's Developer switch for UAE per-line VAT (settings.vat_line_rounding). null = not set = Off
 * (per tax rate on the summed lines, MoF e-invoicing guidelines v2.1 §12.2 item 5). Only a pack with lineVat reads it; other packs are never per line.
 */
let lineVatChoiceValue: boolean | null = null;

export function asLineVatChoice(value: unknown): boolean | null {
  if (value === false || value === "false" || value === "f" || value === 0) return false;
  if (value === true || value === "true" || value === "t" || value === 1) return true;
  return null;
}

export function setLineVatChoice(value: unknown): void {
  lineVatChoiceValue = asLineVatChoice(value);
}

export function lineVatChoice(): boolean | null {
  return lineVatChoiceValue;
}

/** An explicit regime wins; empty means the open company's regime. */
export function resolveRegime(code: unknown): string {
  const c = String(code ?? "").trim().toUpperCase();
  return c || activeRegimeId;
}

export function packMeta(code: unknown): PackMeta {
  const id = resolveRegime(code);
  const meta = PACK_META[id];
  if (!meta) throw new Error(`Tax regime "${id}" is not available in this version`);
  return meta;
}

export type CountryChoice = { code: string; name: string; regime: string; currency: string; currencyDecimals: number; preview: boolean };

const choiceOf = (m: PackMeta): CountryChoice => ({ code: m.country, name: m.countryName, regime: m.id, currency: m.currency, currencyDecimals: m.currencyDecimals, preview: m.preview });

/** Every country this version has a pack for (a company of it can be opened, a backup of it restored). */
export function registeredCountries(): CountryChoice[] {
  return Object.values(PACK_META).map(choiceOf);
}

/** The countries the Country step offers: released packs; a preview pack only when asked for (the Developer). */
export function availableCountries(opts?: { preview?: boolean }): CountryChoice[] {
  return registeredCountries().filter((c) => (!c.preview || Boolean(opts?.preview)));
}

/** A country this version has a pack for, or null. Empty input is the default country (old books, old callers). */
export function countryChoice(code: unknown): CountryChoice | null {
  const c = String(code ?? "").trim().toUpperCase() || DEFAULT_REGIME;
  return registeredCountries().find((x) => x.code === c) ?? null;
}
