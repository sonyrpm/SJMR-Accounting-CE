/**
 * Tax system, Phase 0 (S1). Types only.
 * A "pack" is one country's tax rules. The engine asks the pack of the company's regime for every document.
 */
export type TaxRole = "sale" | "purchase";
export type TaxDocType =
  | "invoice"
  | "proforma"
  | "quotation"
  | "purchase"
  | "purchase_order"
  | "credit_note"
  | "debit_note";
export type TaxKind = "STANDARD" | "ZERO" | "EXEMPT" | "REVERSE";
export type TaxDirection = "OUTPUT" | "INPUT";

export type TaxContext = {
  /** Regime code of the company, for example "AE". Empty means "AE" (old books). */
  regime: string;
  docType: TaxDocType;
  role: TaxRole;
  /** Tax point date, yyyy-mm-dd. Packs that change rates by date use it. */
  date: string;
  kind: TaxKind | string;
  discount: number;
  /** Line amounts are before tax. ratePct is a percent, for example 5 for 5%. */
  lines: { amount: number; ratePct: number; taxRateId?: string | null }[];
  /** Used by later packs (state / emirate of supply). */
  placeOfSupply?: string | null;
  /** Where the supply comes from (the supplier's state), for packs that tell inside from between states. */
  originPlace?: string | null;
};

export type TaxLineResult = {
  taxable: number;
  discountShare: number;
  taxes: { component: string; ratePct: number; amount: number }[];
};

export type TaxComponentTotal = { component: string; direction: TaxDirection; amount: number };

export type TaxResult = {
  regime: string;
  packVersion: string;
  subtotal: number;
  discount: number;
  taxable: number;
  taxTotal: number;
  /** What the party pays or owes for this document (same meaning as today's total_amount). */
  total: number;
  /** Document tax kind after the rules (same meaning as applyLineTaxes "kind"). */
  kind: string;
  lines: TaxLineResult[];
  components: TaxComponentTotal[];
};

/**
 * E-invoice adapter (Phase 0, S11: the interface only). A country's e-invoice format is one adapter of its pack.
 * Nothing in the program calls an adapter yet; the first real ones (UAE PINT AE, India IRP) come with their packs.
 */
export type EInvoiceDocument = {
  docType: TaxDocType;
  id: string;
  number: string;
  /** Document date, yyyy-mm-dd. */
  date: string;
  currency: string;
  party: { name: string; taxNumber?: string; country?: string };
  /** The result the tax engine gave for this document. */
  tax: TaxResult;
};

export type EInvoiceCompany = {
  name: string;
  taxNumber?: string;
  country: string;
  regime: string;
};

export type EInvoiceFile = { format: string; fileName: string; content: string };

export type EInvoiceSubmitResult = { status: string; reference?: string };

export type EInvoiceAdapter = {
  /** For example "ae-peppol-pint", "sa-zatca", "in-irp". */
  id: string;
  name: string;
  /** True when this document must (or may) be sent in this format. */
  applicable(doc: EInvoiceDocument, company: EInvoiceCompany): boolean;
  /** The file for the document (a file export; the user uploads it where the country needs it). */
  build(doc: EInvoiceDocument, company: EInvoiceCompany): EInvoiceFile;
  /** Optional online send, for countries that allow it. */
  submit?(file: EInvoiceFile): Promise<EInvoiceSubmitResult>;
};

export type RegimePack = {
  /** Regime code, for example "AE". */
  id: string;
  version: string;
  name: string;
  /** Ledger account codes of this regime's tax accounts (read by the tax check; S4 moves the journal to them). */
  accounts: { output: string; input: string };
  /** Usual (standard) rate in percent; used only by checks that compare an imported document with the usual rate. */
  standardRatePct: number;
  computeDocument(ctx: TaxContext): TaxResult;
  /** E-invoice formats of this country. Empty or missing = none. */
  eInvoice?: EInvoiceAdapter[];
};
