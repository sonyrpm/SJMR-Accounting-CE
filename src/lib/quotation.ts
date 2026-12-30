import { quotationPdfOptions, validateQuotationPdfOptions, type QuotationPdfOptions } from "./quotation-pdf-options.ts";
/** Quotation-only presentation. No stock, posting or tax calculations. */
export const QUOTATION_TEXT_FIELDS = {
  subject: "subject", siteLocation: "site_location", introduction: "introduction", scopeNotes: "scope_notes",
  deliveryTerms: "delivery_terms", warrantyTerms: "warranty_terms", exclusions: "exclusions", additionalTerms: "additional_terms",
} as const;
export type QuotationTextField = keyof typeof QUOTATION_TEXT_FIELDS;
export type QuotationDetails = Record<QuotationTextField, string> & {
  layoutMode: "standard" | "professional";
  pdfLetterhead: boolean;
  pdfOptions?: QuotationPdfOptions;
  draftTaxNote?: string;
};

export function quotationDetails(input?: unknown): QuotationDetails {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return {
    pdfOptions: quotationPdfOptions(raw.pdfOptions, raw.pdfLetterhead === true),
    draftTaxNote: String(raw.draftTaxNote || ""),
    layoutMode: raw.layoutMode === "professional" ? "professional" : "standard",
    pdfLetterhead: quotationPdfOptions(raw.pdfOptions, raw.pdfLetterhead === true).mode !== "newcw",
    ...Object.fromEntries(Object.keys(QUOTATION_TEXT_FIELDS).map((key) => [key, String(raw[key] ?? "").replace(/\r\n?/g, "\n")])),
  } as QuotationDetails;
}

export function hasQuotationControl(text: string): boolean {
  return Array.from(text).some((character) => {
    const code = character.codePointAt(0) || 0;
    return code < 32 && ![9, 10, 13].includes(code);
  });
}

export function validateQuotationDetails(input: unknown, options: { draft?: boolean } = {}): QuotationDetails {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid quotation details");
  const raw = input as Record<string, unknown>;
  if (!["standard", "professional"].includes(String(raw.layoutMode))) throw new Error("Choose Standard or Professional quotation");
  if (raw.pdfLetterhead != null && typeof raw.pdfLetterhead !== "boolean") throw new Error("Invalid quotation PDF option");
  for (const key of Object.keys(QUOTATION_TEXT_FIELDS)) {
    if (raw[key] != null && typeof raw[key] !== "string") throw new Error(`Invalid quotation ${key}`);
    const max = key === "subject" || key === "siteLocation" ? 500 : 20000;
    if (String(raw[key] ?? "").length > max) throw new Error(`Quotation ${key} exceeds ${max} characters`);
    if (hasQuotationControl(String(raw[key] ?? ""))) throw new Error(`Unsupported control character in quotation ${key}`);
  }
  raw.pdfOptions = validateQuotationPdfOptions(raw.pdfOptions, raw.pdfLetterhead === true);
  return quotationDetails(raw);
}

export function quotationFromRow(row: Record<string, unknown>): QuotationDetails {
  return quotationDetails({ layoutMode: row.layout_mode, pdfLetterhead: row.pdf_letterhead, draftTaxNote: row.tax_pending, pdfOptions: row.pdf_options,
    ...Object.fromEntries(Object.entries(QUOTATION_TEXT_FIELDS).map(([key, column]) => [key, row[column]])),
  });
}

export function quotationFilename(no: string, customer: string, extension: "xlsx" | "docx"): string {
  const safe = (text: string) => Array.from(text.normalize("NFKC")).filter((c) => (c.codePointAt(0) || 0) >= 32 && c.codePointAt(0) !== 127).join("").replace(/[<>:"/\\|?*]/g, "-").replace(/[. ]+$/g, "").slice(0, 70);
  return `Quotation_${safe(no) || "Saved"}_${safe(customer) || "Customer"}.${extension}`;
}

/** Presentation only: keep the linked item name above the saved description and specifications. */
export function quotationItemText(itemName: string, description: string, extraDesc: string): { description: string; extraDesc: string } {
  const name = itemName.trim();
  if (!name) return { description, extraDesc };
  const differs = description.trim() && description.trim().toLocaleLowerCase() !== name.toLocaleLowerCase();
  return { description: name, extraDesc: [differs ? description : "", extraDesc].filter(Boolean).join("\n") };
}

/** Advice only: never used as a save or export gate. */
export function quotationReviewFields(input: { customerId: string; validUntil: string; total: number; quotation: unknown; items: { description: string; unitCode?: string }[] }, today: string) {
  const details = quotationDetails(input.quotation);
  const findings: { field: "customer" | "validity" | "price" | "tax" | "header" | "unit"; message: string }[] = [];
  if (!input.customerId) findings.push({ field: "customer", message: "Select the customer before sending." });
  if (!input.validUntil) findings.push({ field: "validity", message: "Add the quotation validity date before sending." });
  else if (input.validUntil < today) findings.push({ field: "validity", message: "The quotation validity date has expired. Review it before sending." });
  if (!(input.total > 0)) findings.push({ field: "price", message: "Review item prices and the grand total before sending." });
  if (details.draftTaxNote) findings.push({ field: "tax", message: "Complete tax details; current tax and totals are estimates." });
  const described = input.items.filter(item => item.description.trim());
  if (described.some(item => !item.unitCode?.trim())) findings.push({ field: "unit", message: "Confirm units for the item lines with no unit." });
  return findings;
}

export function quotationReview(input: Parameters<typeof quotationReviewFields>[0], today: string): string[] {
  return quotationReviewFields(input, today).map(finding => finding.message);
}

/** Saved component/rate labels take priority; legacy quotations use their configured rate name. */
export function quotationTaxLines(raw: unknown, amount: number, rateName = ""): { label: string; amount: number }[] {
  let parsed = raw;
  if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { parsed = null; } }
  if (Array.isArray(parsed) && parsed.length && parsed.every(row => row && typeof row.label === "string" && row.label.trim() && typeof row.amount === "number" && Number.isFinite(row.amount))) return parsed.map(row => ({ label: row.label, amount: row.amount }));
  return [{ label: rateName.trim() || "Tax", amount }];
}
