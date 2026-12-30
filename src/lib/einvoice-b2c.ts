import { buyerInScope } from "./tax/packs/ae/einvoice-data.ts";

/**
 * Fix 279 / Fix 629. UAE e-invoicing applies to every business buyer (B2B and B2G). Only a supply to a natural person who is not in
 * business (B2C) is outside (MoF e-invoicing guidelines V2.1, section 6.2), and a customer's tax registration status does not change
 * that (section 6.1). So: a customer marked Business is e-invoiced with or without a TRN, one marked Consumer never is, and one not
 * marked keeps the earlier rule (a TRN means business, no TRN means consumer). Pure: no database, no screen.
 */
export function isB2c(trn: unknown, buyerType?: unknown): boolean {
  return !buyerInScope(trn, buyerType);
}

/**
 * Fix 470b: the applicability rule of the E-invoice panel (Fix 279), shared with the Save warning so both decide the same way:
 * a document is in scope unless the sale is to a consumer.
 */
export function einvoiceAppliesTo(trn: unknown, buyerType?: unknown): boolean {
  return !isB2c(trn, buyerType);
}

export function b2cNotice(customerName: string, kind: "invoice" | "credit-note", buyerType?: unknown): string {
  const who = String(customerName || "").trim() || "This customer";
  const doc = kind === "invoice" ? "invoice" : "credit note";
  const plain = kind === "invoice" ? "tax invoice" : "credit note";
  if (String(buyerType ?? "").trim().toLowerCase() === "consumer") {
    return `Not e-invoiced: ${who} is marked as a consumer (a person not in business, B2C). E-invoicing does not apply to B2C, so this ${doc} stays an ordinary ${plain} and nothing is sent.`;
  }
  return `Not e-invoiced: ${who} has no TRN, so SJMR treats the sale as a consumer sale (B2C), which is outside e-invoicing: this ${doc} stays an ordinary ${plain} and nothing is sent. If ${who} is a business (a company, trader or government body), it must get e-invoices even without a TRN: open the customer in Customers and set "Customer type (e-invoicing)" to Business.`;
}
