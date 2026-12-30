/** Pack AE (UAE VAT): the facts other code needs without loading the tax engine. No imports on purpose. */
export const AE_META = {
  id: "AE",
  version: "1",
  name: "United Arab Emirates VAT",
  country: "AE",
  countryName: "United Arab Emirates",
  currency: "AED",
  currencyDecimals: 2,
  accounts: { output: "6014", input: "2010" },
  standardRatePct: 5,
  /** Screens and print: what the company and party tax number is called, whether parties carry a state, the item tax code. */
  /** What the tax is called on screens and prints. */
  taxName: "VAT",
  taxIdLabel: "TRN",
  /** Fix 830: a TRN written in digits has 15 (the party import refuses another length; a foreign tax number with letters is kept). */
  taxIdDigits: 15,
  partyState: false,
  itemTaxCodeLabel: "",
  preview: false,
  // Fix 408 / Fix 481: UAE pack supports the per-line VAT switch; Off by default (per rate on summed lines, MoF v2.1), explicit On = per line (FTA VATP006).
  lineVat: true,
  /** true: tax documents (invoices, purchases, notes) can be saved and posted with this pack. */
  documents: true,
  /** Fix 405: VAT treatment of a customer or supplier (Zoho Books UAE codes). Empty on a party = worked out from its TRN and country. */
  partyTreatments: [
    { code: "vat_registered", label: "VAT registered" },
    { code: "vat_not_registered", label: "Not VAT registered" },
    { code: "gcc_vat_registered", label: "GCC VAT registered" },
    { code: "gcc_vat_not_registered", label: "GCC not VAT registered" },
    { code: "non_gcc", label: "Outside the GCC" },
    { code: "dz_vat_registered", label: "Designated zone, VAT registered" },
    { code: "dz_vat_not_registered", label: "Designated zone, not VAT registered" },
  ],
} as const;
