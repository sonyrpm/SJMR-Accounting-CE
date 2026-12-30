import { quotationHeaderPlan, type QuotationHeaderPlan } from "./quotation-header.ts";
import type { PrintDoc, PrintLine } from "./invoice-theme.ts";
import type { Setting } from "./types.ts";
import { quotationDetails, quotationTaxLines, type QuotationDetails } from "./quotation.ts";
import { formatInvoiceAmount, invoiceDecimals } from "./amount-format.ts";
import { spellNumber } from "./spell-number.ts";
import { profileFromSettings } from "./tax/profile.ts";
import { packMeta } from "./tax/meta.ts";
import { formatDate } from "./utils.ts";
import { parsePrintOpts } from "./invoice-theme.ts";

export type QuotationExportModel = {
  draft: boolean; warnings: string[]; pdfHeader?: QuotationHeaderPlan;
  no: string; date: string; validUntil: string; dateText: string; validUntilText: string; preparedBy: string; currency: string; decimals: number;
  customer: { name: string; address: string; phone: string; taxId: string; taxIdLabel: string };
  company: { name: string; address: string; contact: string; taxId: string; logo: string };
  details: QuotationDetails; lines: PrintLine[];
  totals: { label: string; value: number; grand?: boolean }[];
  terms: { label: string; text: string }[];
  words: string; fmt: (value: number) => string; rateFmt: (value: number) => string;
  signature: { company: boolean; customer: boolean; companyText: string; customerText: string; image: string; stamp: string };
};

/** A read-only snapshot of saved values. Internal notes are deliberately absent. */
export function quotationExportModel(settings: Setting, doc: PrintDoc): QuotationExportModel {
  if (doc.items.length > 1000) throw new Error("This quotation exceeds 1,000 lines. Export smaller quotations.");
  const size = JSON.stringify(doc).length;
  if (size > 2_000_000) throw new Error("This quotation is too large to export on this device.");
  const details = quotationDetails(doc.quotation);
  const pack = packMeta(settings.tax_regime);
  const currency = String(settings.currency || pack.currency);
  const decimals = invoiceDecimals(settings.invoice_decimals, profileFromSettings({ ...settings }).currencyDecimals);
  const fmt = (n: number) => formatInvoiceAmount(n, currency, decimals);
  const taxRows = quotationTaxLines(doc.taxLines, doc.vatAmount);
  const totals: QuotationExportModel["totals"] = [{ label: "Subtotal", value: doc.subtotal }];
  if (doc.discount) totals.push({ label: "Discount", value: doc.discount }, { label: "Taxable amount", value: doc.subtotal - doc.discount });
  totals.push(...taxRows.map((row) => ({ label: row.label, value: row.amount })), { label: "Grand total", value: doc.totalAmount, grand: true });
  const warnings = [!doc.customerName ? "Customer not selected" : "", !doc.validUntil ? "Validity not entered" : "", !(doc.totalAmount > 0) ? "Price not entered" : "", details.draftTaxNote || ""].filter(Boolean);
  if (details.draftTaxNote) for (const total of totals) total.label = `Estimated ${total.label.toLowerCase()}`;
  const opts = parsePrintOpts(settings.invoice_print_opts);
  return {
    draft: warnings.length > 0, warnings, pdfHeader: quotationHeaderPlan(settings, doc),
    no: doc.no, date: doc.date, validUntil: doc.validUntil || "", dateText: formatDate(doc.date), validUntilText: formatDate(doc.validUntil), preparedBy: doc.preparedBy || "", currency, decimals, details,
    customer: { name: doc.customerName, address: doc.customerAddress || "", phone: doc.customerPhone || "", taxId: doc.customerTrn || "", taxIdLabel: pack.taxIdLabel },
    company: { name: settings.company_name, address: settings.address, contact: [settings.phone, settings.email].filter(Boolean).join(" · "), taxId: settings.vat_trn, logo: settings.logo_url || "" },
    lines: doc.items.map((it) => ({ ...it })), totals,
    terms: [
      { label: "Payment terms", text: doc.terms || "" }, { label: "Delivery / completion", text: details.deliveryTerms },
      { label: "Warranty", text: details.warrantyTerms }, { label: "Exclusions", text: details.exclusions }, { label: "Additional terms", text: details.additionalTerms },
    ].filter((t) => t.text.trim()),
    words: spellNumber(doc.totalAmount, currency), fmt,
    rateFmt: (n) => new Intl.NumberFormat("en", { minimumFractionDigits: decimals, maximumFractionDigits: Math.max(4, decimals) }).format(n),
    signature: { company: opts.signCompany, customer: opts.signCustomer, companyText: opts.signText, customerText: opts.custSignText,
      image: opts.signCompany ? settings.signature_url || "" : "", stamp: opts.signCompany && settings.show_stamp_on_pdf !== false ? settings.stamp_url || "" : "" },
  };
}
