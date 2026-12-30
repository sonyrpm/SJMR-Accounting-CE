/**
 * Pack GEN (General, any country), Fix 639. Unlike AE and IN its facts are not fixed: they follow the open company's own tax setup
 * (settings.general_tax), set by setGeneralTax when the books open. Only the import of the setup type, so meta.ts stays light.
 */
import { GENERAL_TAX_DEFAULT, partAccountsOf, type GeneralTax } from "./profile.ts";

export const GEN_META = {
  id: "GEN",
  version: "1",
  name: "General (any country)",
  country: "GEN",
  countryName: "General (any country)",
  currency: "USD",
  currencyDecimals: 2,
  /** Same ledger codes as the shared chart: 6014 output tax, 2010 input tax. They post nothing while the tax is off. */
  accounts: { output: "6014", input: "2010" },
  standardRatePct: 0,
  taxName: GENERAL_TAX_DEFAULT.taxName,
  taxIdLabel: GENERAL_TAX_DEFAULT.taxIdLabel,
  partyState: false,
  itemTaxCodeLabel: "",
  preview: false,
  documents: true,
  /** Fix 640: accounts of the 2nd and 3rd part while the tax is split (set by setGeneralTax). */
  partAccounts: [] as { output: string; input: string }[],
};

let current: GeneralTax = { ...GENERAL_TAX_DEFAULT };

/** The open General company's setup. Other regimes leave it at the default (tax off). */
export function setGeneralTax(value: GeneralTax): void {
  current = { ...value };
  GEN_META.taxName = value.taxName;
  GEN_META.taxIdLabel = value.taxIdLabel;
  GEN_META.standardRatePct = value.taxOn ? value.defaultRatePct : 0;
  // Fix 640 / 647 / 648: the accounts of parts 2 and 3 and of the extra taxes (the tax check and the tax account list use them)
  GEN_META.partAccounts = [
    ...(value.parts.length >= 2 ? partAccountsOf(value).slice(1) : []),
    ...value.extras.map((x) => ({ output: x.output, input: x.input })),
  ];
}

export function generalTax(): GeneralTax {
  return { ...current };
}
