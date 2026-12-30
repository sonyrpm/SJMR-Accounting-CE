/** Pack IN (India GST): the facts other code needs without loading the tax engine. No imports on purpose. */
export const IN_META = {
  id: "IN",
  version: "1",
  name: "India GST",
  country: "IN",
  countryName: "India",
  currency: "INR",
  currencyDecimals: 2,
  /** The main accounts are the CGST ones; every tax line of an Indian document names its own component account. */
  accounts: { output: "6014", input: "2010" },
  components: {
    CGST: { output: "6014", input: "2010" },
    SGST: { output: "6016", input: "2011" },
    UTGST: { output: "6017", input: "2012" },
    IGST: { output: "6018", input: "2013" },
  },
  standardRatePct: 18,
  taxName: "GST",
  taxIdLabel: "GSTIN",
  /** Customers, suppliers and the company carry a state (the GST place of supply); items carry an HSN / SAC code. */
  partyState: true,
  itemTaxCodeLabel: "HSN / SAC",
  /** Released (Fix 106): every user sees India on the Country step. A pack that is not ready is registered with `preview: true` (Developer only). */
  preview: false,
  documents: true,
} as const;
