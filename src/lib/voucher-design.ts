import { formatInvoiceAmount } from "./amount-format.ts";

export const VOUCHER_FIELDS = [
  ["logo", "Company logo"], ["companyName", "Company name"], ["companyAddress", "Company address"],
  ["companyPhone", "Company phone"], ["companyEmail", "Company email"],
  ["partyCode", "Party code"], ["partyAddress", "Party address"], ["partyPhone", "Party phone"],
  ["method", "Payment method"], ["account", "Cash or bank account"], ["bank", "Bank name"],
  ["chequeNo", "Cheque number"], ["chequeDate", "Cheque date"],
  ["description", "Description"], ["notes", "Notes"], ["words", "Amount in words"],
  ["allocated", "Total against invoices"], ["onAccount", "Against account"],
  ["partyBefore", "Party balance before posting"], ["partyBalance", "Party balance after posting"],
] as const;

export const VOUCHER_COLUMNS = [
  ["document", "Invoice or bill number"], ["date", "Invoice or bill date"],
  ["total", "Invoice or bill total"], ["amount", "Receipt or payment amount"], ["balance", "Invoice balance after payment"],
] as const;

export type VoucherField = (typeof VOUCHER_FIELDS)[number][0];
type Field = VoucherField;
export type VoucherColumn = (typeof VOUCHER_COLUMNS)[number][0];
export type VoucherDesign = {
  enabled?: boolean;
  fields?: Partial<Record<Field, boolean>>;
  columns?: VoucherColumn[];
  labels?: Partial<Record<VoucherColumn, { en: string; ar: string }>>;
  hideZero?: boolean;
  useDefaultDescription?: boolean;
  defaultDescription?: string;
  descriptionArabic?: boolean;
  defaultDescriptionAr?: string;
  showFooter?: boolean;
  footer?: string;
  /** Fix 769: the company stamp and the signature picture each print or not (both on unless switched off). */
  showStamp?: boolean;
  showSignature?: boolean;
  /** Fix 769: a "Customer copy" mark, top right, on the simple receipt (the copy that is given to the customer). */
  customerCopy?: boolean;
  customerCopyText?: string;
  /** Fix 769: a signature picture used on this voucher only (receipts / payments), instead of the one on invoices. */
  signatureUrl?: string;
  /** Fix 769: receipts only: how many copies the print preview starts with (1 to 4). */
  copies?: number;
  /** Fix 772: the professional look (amount box, payment strip, status chips, words band, footer). */
  professional?: boolean;
  showInvoiceBalance?: boolean;
  showTaxIds?: boolean;
  showPreparedBy?: boolean;
  /** Fix 772: English only on this voucher (the Arabic text is switched off), whatever language the company prints. */
  english?: boolean;
  /** Fix 772: an "Approved by" signature box (manager) between the customer / party and the authorized signature. Off by default. */
  approvedBy?: boolean;
};

export const VOUCHER_SIGNATURE_MAX_CHARS = 1_300_000;

/** The invoice print switches a voucher field falls back to when the voucher design does not set it. */
export type VoucherFieldFallback = { logo?: boolean; companyName?: boolean; address?: boolean; phone?: boolean; email?: boolean; showWords?: boolean };

/**
 * Fix 677: one rule for "does this field print": the voucher design's own tick, else the invoice print switch (company block,
 * amount in words), else on, except the two party balances (off unless ticked). The print and the Voucher Design ticks both use it.
 */
export function voucherFieldOn(fields: VoucherDesign["fields"] | undefined, key: VoucherField, opts: VoucherFieldFallback): boolean {
  const own = fields?.[key];
  if (typeof own === "boolean") return own;
  switch (key) {
    case "logo": return opts.logo !== false;
    case "companyName": return opts.companyName !== false;
    case "companyAddress": return opts.address !== false;
    case "companyPhone": return opts.phone !== false;
    case "companyEmail": return opts.email !== false;
    case "words": return opts.showWords !== false;
    case "partyBefore":
    case "partyBalance": return false;
    default: return true;
  }
}

export const DEFAULT_VOUCHER_COLUMNS: VoucherColumn[] = ["document", "date", "total", "amount"];

type VoucherExtraField = "showInvoiceBalance" | "showTaxIds" | "showPreparedBy";

/** Older Professional designs included these fields before they had individual switches. */
export function voucherExtraFieldOn(design: VoucherDesign | undefined, key: VoucherExtraField): boolean {
  return design?.[key] ?? (design?.professional === true);
}

export function voucherWithLook(design: VoucherDesign, professional: boolean): VoucherDesign {
  return {
    ...design, professional,
    showInvoiceBalance: voucherExtraFieldOn(design, "showInvoiceBalance"),
    showTaxIds: voucherExtraFieldOn(design, "showTaxIds"),
    showPreparedBy: voucherExtraFieldOn(design, "showPreparedBy"),
  };
}

export function voucherColumnsForDesign(design: VoucherDesign | undefined): VoucherColumn[] {
  if (design?.enabled && design.columns) return design.columns;
  return voucherExtraFieldOn(design, "showInvoiceBalance") ? [...DEFAULT_VOUCHER_COLUMNS, "balance"] : DEFAULT_VOUCHER_COLUMNS;
}

export function parseVoucherDesign(raw: unknown): VoucherDesign {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const fields: VoucherDesign["fields"] = {};
  if (obj.fields && typeof obj.fields === "object") {
    const inputs = obj.fields as Record<string, unknown>;
    for (const [key] of VOUCHER_FIELDS) if (typeof inputs[key] === "boolean") fields[key] = inputs[key];
  }
  const columns = Array.isArray(obj.columns)
    ? Array.from(new Set(obj.columns.filter((key): key is VoucherColumn => VOUCHER_COLUMNS.some(([id]) => id === key))))
    : undefined;
  const labels: NonNullable<VoucherDesign["labels"]> = {};
  if (obj.labels && typeof obj.labels === "object") {
    const inputs = obj.labels as Record<string, unknown>;
    for (const [key] of VOUCHER_COLUMNS) {
      const value = inputs[key];
      if (value && typeof value === "object") {
        const pair = value as Record<string, unknown>;
        labels[key] = { en: cleanText(pair.en, 45), ar: cleanText(pair.ar, 45) };
      }
    }
  }
  return {
    enabled: obj.enabled === true, fields, columns, labels, hideZero: obj.hideZero === true,
    useDefaultDescription: obj.useDefaultDescription === true,
    defaultDescription: cleanText(obj.defaultDescription, 400),
    descriptionArabic: obj.descriptionArabic === true,
    defaultDescriptionAr: cleanText(obj.defaultDescriptionAr, 400),
    showFooter: obj.showFooter === true, footer: cleanText(obj.footer, 160),
    ...(typeof obj.showStamp === "boolean" ? { showStamp: obj.showStamp } : {}),
    ...(typeof obj.showSignature === "boolean" ? { showSignature: obj.showSignature } : {}),
    ...(obj.customerCopy === true ? { customerCopy: true } : {}),
    ...(obj.professional === true ? { professional: true } : {}),
    ...(typeof obj.showInvoiceBalance === "boolean" ? { showInvoiceBalance: obj.showInvoiceBalance } : {}),
    ...(typeof obj.showTaxIds === "boolean" ? { showTaxIds: obj.showTaxIds } : {}),
    ...(typeof obj.showPreparedBy === "boolean" ? { showPreparedBy: obj.showPreparedBy } : {}),
    ...(obj.english === true ? { english: true } : {}),
    ...(obj.approvedBy === true ? { approvedBy: true } : {}),
    ...(Number.isInteger(obj.copies) && Number(obj.copies) >= 2 && Number(obj.copies) <= 4 ? { copies: Number(obj.copies) } : {}),
    ...(typeof obj.signatureUrl === "string" && /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(obj.signatureUrl) && obj.signatureUrl.length <= VOUCHER_SIGNATURE_MAX_CHARS ? { signatureUrl: obj.signatureUrl } : {}),
    ...(cleanText(obj.customerCopyText, 30).trim() ? { customerCopyText: cleanText(obj.customerCopyText, 30).trim() } : {}),
  };
}

function cleanText(value: unknown, size: number) {
  return typeof value === "string" ? value.slice(0, size) : "";
}

type VoucherDescriptionKind = "receipt" | "payment";
type DescriptionContext = {
  kind: VoucherDescriptionKind;
  date: string;
  amount: number;
  currency?: string | null;
  decimals: number;
  partyBalance?: number;
  allocations: readonly { documentNo: string; remainingBalance?: number }[];
};

export function standardVoucherDescription(kind: VoucherDescriptionKind, arabic = false): string {
  if (kind === "receipt") return arabic
    ? "تم استلام دفعة من {party_name}{invoice_reference}.\n{invoice_balance_details}\n{customer_balance_details}"
    : "Payment received from {party_name}{invoice_reference}.\n{invoice_balance_details}\n{customer_balance_details}";
  return arabic
    ? "تم دفع مبلغ إلى {party_name}{bill_reference}.\n{bill_balance_details}\n{supplier_balance_details}"
    : "Payment made to {party_name}{bill_reference}.\n{bill_balance_details}\n{supplier_balance_details}";
}

export function voucherDescriptionPlaceholders(kind: VoucherDescriptionKind) {
  const doc = kind === "receipt" ? "invoice" : "bill";
  const party = kind === "receipt" ? "customer" : "supplier";
  return [
    ["party_name", "Customer or supplier name"], ["voucher_no", "Voucher number"],
    ["voucher_date", "Voucher date"], ["payment_method", "Payment method"],
    ["amount", "Amount with currency"], ["currency", "Currency"],
    [`${doc}_numbers`, `Linked ${doc} numbers`], [`${doc}_reference`, `Against ${doc} clause`],
    [`${doc}_balance`, `Remaining balance by ${doc}`], [`${doc}_balance_details`, `Remaining ${doc} balance clause`],
    [`${party}_balance`, `${party} balance after posting`], [`${party}_balance_details`, `${party} balance clause`],
  ] as const;
}

export function voucherDefaultDescription(
  design: VoucherDesign | undefined,
  party: string,
  no: string,
  method: string,
  context?: DescriptionContext,
) {
  if (!design?.useDefaultDescription) return "";
  const kind = context?.kind ?? "receipt";
  const receipt = kind === "receipt";
  const doc = receipt ? "invoice" : "bill";
  const partyKind = receipt ? "customer" : "supplier";
  const currency = String(context?.currency || "").trim().toUpperCase();
  const displayAmount = (n: number) => [currency, formatInvoiceAmount(n, currency, context?.decimals ?? 2)].filter(Boolean).join(" ");
  const documents = context?.allocations ?? [];
  const hasBalance = (n: number | undefined): n is number => n != null && Number.isFinite(n) && Math.abs(n) >= 1;
  const numbers = documents.map((a) => a.documentNo).join(", ");
  const documentBalances = documents.flatMap(({ documentNo, remainingBalance }) =>
    hasBalance(remainingBalance) ? [`${documentNo} (${displayAmount(remainingBalance)})`] : [],
  ).join(", ");
  const partyBalance = context?.partyBalance;
  const render = (template: string, ar: boolean) => {
    const documentNoun = ar ? (receipt ? "الفاتورة" : "فاتورة المورد") : receipt ? "invoice" : "supplier invoice";
    const partyNoun = ar ? (receipt ? "للعميل" : "للمورد") : receipt ? "Customer" : "Supplier";
    const paymentMethod = method.replaceAll("_", " ");
    const arabicMethods: Record<string, string> = {
      CASH: "نقدًا", BANK: "تحويل بنكي", "BANK TRANSFER": "تحويل بنكي",
      CARD: "بطاقة", CHEQUE: "شيك", PDC: "شيك مؤجل",
    };
    const values: Record<string, string> = {
      party_name: party, voucher_no: no, payment_method: ar ? (arabicMethods[paymentMethod.toUpperCase()] || paymentMethod) : paymentMethod,
      voucher_date: context?.date || "", amount: context ? displayAmount(context.amount) : "", currency,
      [`${doc}_numbers`]: numbers,
      [`${doc}_no`]: numbers,
      [`${doc}_reference`]: numbers
        ? ar ? ` مقابل ${documentNoun} رقم ${numbers}` : ` against ${documentNoun}${documents.length > 1 ? "s" : ""} ${numbers}`
        : "",
      [`${doc}_balance`]: documentBalances,
      [`${doc}_balance_details`]: documentBalances
        ? `${ar ? `الرصيد المتبقي على ${documentNoun}` : `Remaining ${doc} balance`}: ${documentBalances}.`
        : "",
      [`${partyKind}_balance`]: hasBalance(partyBalance) ? displayAmount(partyBalance) : "",
      [`${partyKind}_balance_details`]: hasBalance(partyBalance)
        ? ar
          ? `${partyBalance < 0 ? "الرصيد الدائن" : "الرصيد المستحق"} ${partyNoun}: ${displayAmount(Math.abs(partyBalance))}.`
          : `${partyNoun} ${partyBalance < 0 ? "credit balance" : "balance due"}: ${displayAmount(Math.abs(partyBalance))}.`
        : "",
    };
    return template.split(/\r?\n/).map((line) => {
      let missing = false;
      const rendered = line.replace(/\{([a-z_]+)\}/g, (token, key: string) => {
        if (!Object.hasOwn(values, key)) return token;
        if (!values[key] && !key.endsWith("_reference") && !key.endsWith("_details")) missing = true;
        return values[key];
      });
      return missing ? "" : rendered.trim();
    }).filter(Boolean).join("\n");
  };
  const english = render(design.defaultDescription?.trim() || standardVoucherDescription(kind), false);
  const arabic = design.descriptionArabic ? render(design.defaultDescriptionAr?.trim() || standardVoucherDescription(kind, true), true) : "";
  return [english, arabic].filter(Boolean).join("\n");
}
