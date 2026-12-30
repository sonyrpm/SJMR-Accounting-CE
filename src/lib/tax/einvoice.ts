/**
 * Finds the e-invoice adapter of a company's tax regime (S11). Not used by any screen yet.
 * The regime is the open company's unless one is given, like every other tax lookup.
 */
import { regimeFor } from "./regime.ts";
import type { EInvoiceAdapter, EInvoiceCompany, EInvoiceDocument, EInvoiceFile } from "./types.ts";

export function eInvoiceAdapters(regime?: unknown): EInvoiceAdapter[] {
  return regimeFor(regime).eInvoice || [];
}

/** The first adapter that says it applies to the document, or null (no e-invoice needed). */
export function findEInvoiceAdapter(doc: EInvoiceDocument, company: EInvoiceCompany): EInvoiceAdapter | null {
  return eInvoiceAdapters(company.regime).find((adapter) => adapter.applicable(doc, company)) || null;
}

/** The e-invoice file for a document; throws when the company's regime has no adapter for it. */
export function buildEInvoiceFile(doc: EInvoiceDocument, company: EInvoiceCompany): EInvoiceFile {
  const adapter = findEInvoiceAdapter(doc, company);
  if (!adapter) throw new Error("This document does not need an e-invoice file.");
  return adapter.build(doc, company);
}
