/** Phone numbers and message text for WhatsApp. No accounting side effects. */
import { packMeta } from "./tax/meta.ts";

const ALLOWED_VARS = [
  "customer_name",
  "company_name",
  "invoice_number",
  "invoice_date",
  "due_date",
  "currency",
  "subtotal",
  "vat_amount",
  "total_amount",
  "balance_due",
  "receipt_number",
  "receipt_date",
  "receipt_amount",
  "credit_note_number",
  "credit_note_date",
  "credit_note_amount",
  "quotation_number",
  "quotation_date",
  "document_number",
  "document_date",
  "document_type",
  "cash_account",
] as const;

const ALLOWED = new Set<string>(ALLOWED_VARS);

export function whatsAppVarNames() {
  return [...ALLOWED_VARS];
}

export function unsupportedWhatsAppVars(template: string): string[] {
  const found = new Set<string>();
  const re = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template))) {
    const key = m[1].toLowerCase();
    if (!ALLOWED.has(key)) found.add(m[1]);
  }
  return [...found];
}

export function renderWhatsAppTemplate(template: string, vars: Record<string, string | number | undefined>) {
  return String(template || "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, key: string) => {
    const value = vars[key.toLowerCase()];
    return value == null ? "" : String(value);
  });
}

export const WHATSAPP_PDF_FILENAME_DEFAULT = "{{document_type}}-{{document_number}}-{{party_name}}";
export const WHATSAPP_PDF_FILENAME_LIMIT = 240;
export const WHATSAPP_PDF_FILENAME_FIELDS = [
  ["document_type", "Document type"], ["document_number", "Document number"], ["document_date", "Document date"],
  ["party_name", "Customer or supplier name"], ["customer_name", "Customer name"], ["supplier_name", "Supplier name"],
  ["company_name", "Company name"], ["invoice_number", "Sales invoice number"],
] as const;

export function whatsappPdfFilenameError(template: string) {
  if (template.length > WHATSAPP_PDF_FILENAME_LIMIT) return "The PDF filename template is too long.";
  const fields = new Set<string>(WHATSAPP_PDF_FILENAME_FIELDS.map(([field]) => field));
  const tokens = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;
  for (const [, key] of template.matchAll(tokens)) {
    if (!fields.has(key.toLowerCase())) return `Unknown PDF filename variable: ${key}`;
  }
  if (/\{\{|\}\}/.test(template.replace(tokens, ""))) return "Use two braces around each PDF filename variable.";
  return "";
}

function cleanPdfStem(value: string) {
  return value.replace(/\s+/g, " ").replace(/[<>:"/\\|?*\p{Cc}]+/gu, "-")
    .replace(/[.\s-]+$/g, "").replace(/\.pdf$/i, "").replace(/^[.\s-]+|[.\s-]+$/g, "");
}

export function whatsappPdfFilename(template: string, values: Record<string, string | undefined>) {
  const stem = cleanPdfStem(renderWhatsAppTemplate(template.trim(), values)) ||
    cleanPdfStem(renderWhatsAppTemplate(WHATSAPP_PDF_FILENAME_DEFAULT, values)) || "Document";
  const safe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) ? "_" + stem : stem;
  // The desktop bridge allows 120 characters including the PDF extension.
  return `${safe.slice(0, 116).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}.pdf`;
}

/** Fix 361: the dialling code a local number gets, and the length of a local number written without a leading 0, per company country. */
export const WHATSAPP_COUNTRY: Record<string, { code: string; local: number | null; example: string; placeholder: string }> = {
  IN: { code: "91", local: 10, example: "919845011104", placeholder: "9198XXXXXXXX" },
  AE: { code: "971", local: null, example: "971501234567", placeholder: "97150XXXXXXX" },
};

/** The WhatsApp country rules of the open company (the UAE rules when the country is not known). */
export function whatsappCountry(): { code: string; local: number | null; example: string; placeholder: string } {
  let country: string;
  try {
    country = packMeta("").country || "AE";
  } catch {
    country = "AE";
  }
  return WHATSAPP_COUNTRY[country] ?? WHATSAPP_COUNTRY.AE;
}

/**
 * International digits only. A leading 0 is treated as a local number of the company's country (971 for the UAE, 91 for India),
 * and an Indian 10-digit number written without 0 gets 91, unless the user already typed a country code. A doubled code is rejected.
 * `defaultCountry` forces the dialling code (tests); omitted = the open company's country.
 */
export function normalizeWhatsAppNumber(raw: string, defaultCountry?: string): { ok: true; digits: string } | { ok: false; error: string } {
  const country = defaultCountry ? { code: defaultCountry, local: null, example: `${defaultCountry}501234567` } : whatsappCountry();
  const code = country.code;
  let s = String(raw || "").trim().replace(/[\s\-().]/g, "");
  if (!s) return { ok: false, error: "Enter a WhatsApp number." };
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("00")) s = s.slice(2);
  if (!/^\d+$/.test(s)) return { ok: false, error: `Use digits only, with the country code. Example: ${country.example}.` };
  let added = false;
  if (s.startsWith("0")) s = `${code}${s.slice(1)}`;
  else if (country.local && s.length === country.local) {
    s = `${code}${s}`;
    added = true;
  }
  // a number we put the code in front of ourselves (for example 9123456789) is never a doubled code
  if (!added && s.startsWith(code + code)) {
    return { ok: false, error: "This number looks like the country code was entered twice." };
  }
  if (s.length < 8 || s.length > 15) return { ok: false, error: `Enter a WhatsApp number with country code, for example ${country.example}.` };
  return { ok: true, digits: s };
}

/** Internal copies accept comma-separated numbers, normalized using the company's country. */
export function normalizeWhatsAppNumbers(raw: string): { ok: true; numbers: string[] } | { ok: false; error: string } {
  const parts = String(raw || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!parts.length) return { ok: false, error: "Enter at least one WhatsApp number." };
  if (String(raw).length > 4096) return { ok: false, error: "The WhatsApp number list is too long." };
  const numbers: string[] = [];
  for (const [index, value] of parts.entries()) {
    const parsed = normalizeWhatsAppNumber(value);
    if (!parsed.ok) return { ok: false, error: `WhatsApp number ${index + 1}: ${parsed.error}` };
    if (!numbers.includes(parsed.digits)) numbers.push(parsed.digits);
    if (numbers.length > 20) return { ok: false, error: "Enter up to 20 distinct internal WhatsApp numbers." };
  }
  return { ok: true, numbers };
}

export const DEFAULT_TEMPLATES = {
  invoice: `Dear {{customer_name}},

Please find attached Invoice {{invoice_number}} for {{currency}} {{total_amount}}.

Thank you,
{{company_name}}`,
  receipt: `Dear {{customer_name}},

We acknowledge receipt of {{currency}} {{receipt_amount}}.

Receipt No: {{receipt_number}}

Please find the receipt attached.

Thank you,
{{company_name}}`,
  credit_note: `Dear {{customer_name}},

Please find attached Credit Note {{credit_note_number}} for {{currency}} {{credit_note_amount}}.

Thank you,
{{company_name}}`,
  quotation: `Dear {{customer_name}},

Please find attached Quotation {{quotation_number}}.

Thank you,
{{company_name}}`,
  internal_invoice: `Invoice Created

Company: {{company_name}}
Customer: {{customer_name}}
Invoice: {{invoice_number}}
Date: {{invoice_date}}
Total: {{currency}} {{total_amount}}
Balance: {{currency}} {{balance_due}}

Invoice PDF attached.`,
  internal_receipt: `Receipt Created

Company: {{company_name}}
Customer: {{customer_name}}
Receipt: {{receipt_number}}
Date: {{receipt_date}}
Amount: {{currency}} {{receipt_amount}}

Receipt PDF attached.`,
  internal_credit_note: `Credit Note Created

Company: {{company_name}}
Customer: {{customer_name}}
Credit Note: {{credit_note_number}}
Date: {{credit_note_date}}
Amount: {{currency}} {{credit_note_amount}}

Credit note PDF attached.`,
  internal_other: `Document created

Company: {{company_name}}
Party: {{customer_name}}
Document: {{document_number}}
Date: {{document_date}}
Total: {{currency}} {{total_amount}}

PDF attached.`,
  internal_copy: `Hi, this is an internal copy. A {{document_type}} of {{currency}} {{total_amount}} was recorded for {{customer_name}} in the {{cash_account}} account. PDF attached.`,
} as const;

export function templateOrDefault(custom: string, key: keyof typeof DEFAULT_TEMPLATES) {
  const text = String(custom || "").trim();
  return text || DEFAULT_TEMPLATES[key];
}
