import { parsePaidStamp, type PaidStampOpts } from "./paid-stamp.ts";
import type { GstExtra } from "./gst-extra.ts";
import { parseGstView, type GstView } from "./gst-view.ts";
import { fitGapPt } from "./fit-columns.ts";
import type { Setting } from "@/lib/types";
import { gstText } from "./gst-layouts.ts";
import { parsePageExtras, type PageExtras } from "./page-extras.ts";

export type InvoiceLayout =
  | "tally"
  | "tally2"
  | "zoho"
  | "uae"
  | "arabic"
  | "boxed"
  | "banded"
  | "formal"
  | "newcw"
  | "newcw2"
  | "newcw3"
  | "newcw4"
  | "gst-tally"
  | "gst-zoho"
  | "gst-sample1"
  | "gst-sample2"
  | "gst-professional"
  | "gen-classic"
  | "gen-modern"
  | "gen-elegant"
  | "gen-standard"
  | "gen-standard-plus"
  | "gen-trade"
  | "gen-trade-compact"
  | "gen-trade-detail"
  | "gen-trade-split"
  | "gen-corporate"
  | "gen-lines"
  | "gen-number";

/**
 * Fix 641: the three layouts of a General company (any country). Each is drawn by an existing sheet (so every Invoice Design option
 * works as there) with its own look on top (CSS class gen-<name>), English only, and the company's own tax name.
 * CE Fix 23: nine sheets of the other countries too, looking as they do there, under neutral names. They have ids of their own on purpose: a
 * General company that never chose a layout has "tally" or "classic" saved by the program and must keep printing with Classic.
 */
export const GEN_LAYOUT_BASE: Readonly<Record<string, InvoiceLayout>> = {
  "gen-classic": "newcw", "gen-modern": "zoho", "gen-elegant": "formal",
  "gen-standard": "tally", "gen-standard-plus": "tally2", "gen-trade": "newcw", "gen-trade-compact": "newcw2", "gen-trade-detail": "newcw3", "gen-trade-split": "newcw4",
  "gen-corporate": "zoho", "gen-lines": "banded", "gen-number": "formal",
};
/** The General layouts with a look of their own on top of the sheet that draws them. */
export function ownGeneralLook(layout: unknown): boolean {
  return layout === "gen-classic" || layout === "gen-modern" || layout === "gen-elegant";
}
export function isGeneralLayout(layout: unknown): boolean {
  return Object.prototype.hasOwnProperty.call(GEN_LAYOUT_BASE, String(layout));
}
/** The sheet that draws a layout (a General layout's base; any other layout itself). */
export function drawnLayout(layout: InvoiceLayout): InvoiceLayout {
  return isGeneralLayout(layout) ? GEN_LAYOUT_BASE[layout] : layout;
}
/** Fix 116: the four boxed "Trade" layouts share one look (and one set of rules); they differ only in how the foot is drawn. */
export const NEWCW_LAYOUTS: readonly InvoiceLayout[] = ["newcw", "newcw2", "newcw3", "newcw4"];
export function isNewCw(layout: unknown): boolean {
  return NEWCW_LAYOUTS.includes(drawnLayout(layout as InvoiceLayout));
}
/** 1 = Trade, 2 = Trade Compact, 3 = Trade Detail, 4 = Trade Split (0 for any other layout). */
export function newcwVariant(layout: unknown): 0 | 1 | 2 | 3 | 4 {
  const i = NEWCW_LAYOUTS.indexOf(drawnLayout(layout as InvoiceLayout));
  return (i + 1) as 0 | 1 | 2 | 3 | 4;
}
/** Fix 940: Modern Lines and Modern Number (saved as "banded" and "formal"): white paper, thin lines, the signatures at the foot of the page. */
export function modernSheet(layout: unknown): "lines" | "number" | null {
  return layout === "banded" || layout === "gen-lines" ? "lines" : layout === "formal" || layout === "gen-number" ? "number" : null;
}
/** Blank space between the items and the totals. The modern sheets keep the totals under the items unless their own tick is on. */
export function expandsTable(layout: unknown, opts: Pick<InvoicePrintOpts, "expandTable" | "expandModern">): boolean {
  return modernSheet(layout) ? opts.expandModern === true : Boolean(opts.expandTable);
}
/** Layouts that were replaced by a Trade layout: companies that chose them now print with the new one. */
export const REPLACED_LAYOUTS: Record<string, InvoiceLayout> = { classic: "newcw2", compact: "newcw3", modern: "newcw4" };

/** Fix 116: Trade Compact / Detail / Split draw compact totals: the Subtotal row and the Discount row only when the invoice has a discount. */
export function totalsRowFlags(layout: unknown, subtotalOn: boolean, discountEnabled: boolean, discount: unknown): { subtotal: boolean; discount: boolean } {
  const compact = newcwVariant(layout) >= 2;
  const hasDiscount = Number(discount || 0) > 0;
  return { subtotal: subtotalOn && (!compact || hasDiscount), discount: discountEnabled && (!compact || hasDiscount) };
}

export type InvoiceTextSize = "vsmall" | "small" | "medium" | "large" | "xlarge";
export type InvoiceLang = "en" | "ar" | "both";

/** hidden: still prints for companies that already chose it, but is no longer offered in Invoice Design. */
// The names are SJMR's own. The ids are saved in the books and in backups, so they never change.
export const INVOICE_LAYOUTS: { id: InvoiceLayout; label: string; labelAr: string; hint: string; hidden?: boolean; india?: boolean; general?: boolean }[] = [
  { id: "tally", label: "Standard", labelAr: "قياسي", hint: "UAE VAT · boxed letterhead" },
  { id: "tally2", label: "Standard Plus", labelAr: "قياسي بلس", hint: "Standard with a Total Amount column" },
  { id: "zoho", label: "Corporate", labelAr: "شركات", hint: "Modern gradient header · green accent" },
  { id: "arabic", label: "Arabic Theme", labelAr: "عربي", hint: "Right-to-left Arabic first" },
  { id: "newcw", label: "Trade", labelAr: "تجاري", hint: "Boxed trading invoice · Bill To / Invoice Details" },
  { id: "boxed", label: "VAT Theme 2", labelAr: "ضريبة ٢", hint: "Full-border trading invoice", hidden: true },
  // Fix 116: Trade Compact / Detail / Split take the place of Classic, Compact and Modern (same boxed look as Trade, different foot).
  { id: "newcw2", label: "Trade Compact", labelAr: "تجاري مختصر", hint: "Trade, compact totals · terms under the totals" },
  { id: "newcw3", label: "Trade Detail", labelAr: "تجاري مفصل", hint: "Trade, words on top · terms and bank beside the totals" },
  { id: "newcw4", label: "Trade Split", labelAr: "تجاري مقسم", hint: "Trade, terms and bank side by side" },
  { id: "banded", label: "Modern Lines", labelAr: "خطوط حديثة", hint: "Thin lines · large title, total at the top" },
  { id: "formal", label: "Modern Number", labelAr: "رقم حديث", hint: "Large invoice number · contacts at the foot" },
  // India GST layouts: offered to India (GST) companies only, drawn by src/components/print/gst/.
  { id: "gst-sample1", label: "GST Tax Invoice", labelAr: "GST Tax Invoice", hint: "India GST · PAN bar, buyer and invoice boxes, UPI QR", india: true },
  { id: "gst-professional", label: "Professional", labelAr: "Professional", hint: "India GST · clean modern, taxable value and tax per line, tax summary, UPI QR", india: true },
  { id: "gst-tally", label: "Standard GST", labelAr: "Standard GST", hint: "India GST · boxed, seller and buyer beside the invoice details, HSN tax summary", india: true },
  { id: "gst-zoho", label: "Corporate GST", labelAr: "Corporate GST", hint: "India GST · soft header, large title, tax summary", india: true },
  { id: "gst-sample2", label: "GST Sample 2", labelAr: "GST Sample 2", hint: "India GST · second sample design", india: true, hidden: true },
  // Fix 641: General (any country) companies only.
  { id: "gen-classic", label: "Classic", labelAr: "Classic", hint: "General · boxed, Bill To and invoice details, totals box", general: true },
  { id: "gen-modern", label: "Modern", labelAr: "Modern", hint: "General · colour header band, clean table, totals on the right", general: true },
  { id: "gen-elegant", label: "Elegant", labelAr: "Elegant", hint: "General · centred letterhead, fine lines, serif title", general: true },
  // CE Fix 23: the sheets of the other countries, for a General company's own tax.
  { id: "gen-standard", label: "Standard", labelAr: "Standard", hint: "General · boxed letterhead, boxes for the customer and the invoice", general: true },
  { id: "gen-standard-plus", label: "Standard Plus", labelAr: "Standard Plus", hint: "General · Standard with a total for each line", general: true },
  { id: "gen-trade", label: "Trade", labelAr: "Trade", hint: "General · full boxes, line totals, totals box", general: true },
  { id: "gen-trade-compact", label: "Trade Compact", labelAr: "Trade Compact", hint: "General · Trade with short totals, terms under the totals", general: true },
  { id: "gen-trade-detail", label: "Trade Detail", labelAr: "Trade Detail", hint: "General · Trade with terms and bank beside the totals", general: true },
  { id: "gen-trade-split", label: "Trade Split", labelAr: "Trade Split", hint: "General · Trade with terms and bank side by side", general: true },
  { id: "gen-corporate", label: "Corporate", labelAr: "Corporate", hint: "General · soft header, company name in two colours, open table", general: true },
  { id: "gen-lines", label: "Modern Lines", labelAr: "Modern Lines", hint: "General · thin lines, large title, total at the top", general: true },
  { id: "gen-number", label: "Modern Number", labelAr: "Modern Number", hint: "General · large invoice number, contacts at the foot", general: true },
];

export const INVOICE_SIZES: { id: InvoiceTextSize; label: string; labelAr: string }[] = [
  { id: "vsmall", label: "V. small", labelAr: "صغير جداً" },
  { id: "small", label: "Small", labelAr: "صغير" },
  { id: "medium", label: "Medium", labelAr: "متوسط" },
  { id: "large", label: "Large", labelAr: "كبير" },
  { id: "xlarge", label: "XL", labelAr: "أكبر" },
];

export const INVOICE_LANGS: { id: InvoiceLang; label: string; labelAr: string; hint: string }[] = [
  { id: "en", label: "English", labelAr: "إنجليزي", hint: "English only" },
  { id: "ar", label: "Arabic", labelAr: "عربي", hint: "Right-to-left" },
  { id: "both", label: "Bilingual", labelAr: "ثنائي", hint: "Arabic on labels only" },
];

export const INVOICE_ACCENTS: { hex: string; label: string }[] = [
  { hex: "#0e7c7b", label: "Teal" },
  { hex: "#1e3a5f", label: "Navy" },
  { hex: "#0c1f2e", label: "Ink" },
  { hex: "#7a2430", label: "Burgundy" },
  { hex: "#1b5e4a", label: "Forest" },
  { hex: "#3d4f5f", label: "Slate" },
  { hex: "#111111", label: "Black" },
];

export type InvoicePrintOpts = {
  logo: boolean;
  companyName: boolean;
  address: boolean;
  email: boolean;
  phone: boolean;
  trn: boolean;
  repeatHeader: boolean;
  terms: boolean;
  notes: boolean;
  received: boolean;
  delivered: boolean;
  signCompany: boolean;
  signCustomer: boolean;
  original: boolean;
  expandTable: boolean;
  /** Fix 940: the same choice for the modern sheets. Unset = off (totals directly under the items). */
  expandModern?: boolean;
  /** Fix 940, Modern Lines: the total in large figures beside the invoice details. Unset = shown. */
  showTotalTop?: boolean;
  /** Fix 311: widen number columns to fit big amounts (Description gives up the space). Default off. */
  fitNumbers?: boolean;
  /** Fix 311: points between the figure and the column line on each side of a widened column (0-6, default 2). */
  /** Space between a figure and its column line (pt); null = the layout's own cell padding. */
  numberGapPt?: number | null;
  signText: string;
  custSignText: string;
  /** millimetres — positive = right */
  custSignX: number;
  /** millimetres — positive = up */
  custSignY: number;
  /** millimetres — positive = right */
  signX: number;
  /** millimetres — positive = up */
  signY: number;
  /** item table body, points */
  itemFontPt: number;
  /** totals / amount in words, points */
  totalsFontPt: number;
  /** undefined = shown, so existing invoices keep the serial column until it is turned off */
  colSn?: boolean;
  colPartNo?: boolean;
  colQty?: boolean;
  /** Hidden until turned on. Does not change the printed invoice while unset. */
  colUnit?: boolean;
  colUnitPrice?: boolean;
  colAmount?: boolean;
  /** Hidden until turned on. The VAT amount column is unchanged. */
  colVatPct?: boolean;
  colVat?: boolean;
  colTotalAmount?: boolean;
  showSubtotal?: boolean;
  showTaxable?: boolean;
  showVatTotal?: boolean;
  showWords?: boolean;
  /** Sales invoices: hide the received-in-full overlay. Unset = visible when settled. */
  hideReceivedStamp?: boolean;
  /** Fix 673: the PAID stamp (replaces the received stamp): on / off, ink, place, size, nudge, tilt, strength, date, Arabic word. */
  paidStamp?: PaidStampOpts;
  /** Hidden until Invoice Design turns it on. Place of Supply also needs the switch under Settings > Tax. */
  showPlaceOfSupply?: boolean;
  /** Shown unless Invoice Design turns it off, so current invoices keep D/O No. */
  showDoNo?: boolean;
  /** Fix 58: PO No on the invoice header (default on). */
  showPoNo?: boolean;
  /** Trade: invoice time (when the invoice was first saved). Hidden until turned on. */
  showTime?: boolean;
  /** Fix 484: Due Date row under Date in the Invoice Details box. Unset = On for UAE e-invoicing, Off otherwise. */
  showDueDate?: boolean;
  /** Trade: company website from Settings. Hidden until turned on. */
  showWebsite?: boolean;
  /** India GST layouts: the totals show the tax as separate rows (CGST, SGST) or as one GST row. Print only. */
  gstTaxDisplay?: "expanded" | "combined";
  /** India GST layouts: tax summary by HSN / rate. Unset = shown when the bill has more than one rate. */
  gstTaxSummary?: boolean;
  /** India GST layouts: UPI QR (needs a "UPI: id" line in the bank details). Unset = shown. */
  gstShowQr?: boolean;
  /** India GST layouts: copy label such as ORIGINAL FOR RECIPIENT. Empty = none. */
  gstCopyLabel?: string;
  /** India GST layouts: declaration / terms text. Empty = the default text. */
  gstDeclaration?: string;
  /** Fix 357: India GST invoice printed as a set of copies (two = original + duplicate, three = + triplicate). Unset = one copy. */
  gstCopySet?: "single" | "two" | "three";
  /** Fix 366: print the e-way bill sheet (Standard style) after the first copy of an invoice that has an e-way bill. */
  gstEwaySheet?: boolean;
  /** Fix 357: India GST layouts: leave out Quantity, Rate and per (service invoices with SAC and amount only). Unset = shown. */
  gstHideQtyRate?: boolean;
  /** Fix 359: the options that suit a GST invoice (company block, columns, words, notes, signatures ...). Unset = as printed before. */
  gstView?: GstView;
  /** Fix 104: border / line thickness of the whole invoice, millimetres, 0.20 to 1.00. Unset = 0.30. Saved per layout. */
  borderMm?: number;
  /** Fix 104: on a multi-page invoice the signature boxes print on the last page only. Unset = on. */
  sigLastOnly?: boolean;
  /** Fix 104: on a multi-page invoice the stamp and signature image print on the last page only. Unset = on. */
  stampLastOnly?: boolean;
  /** Fix 104: each page ends with "Carried forward" and the next begins with "Brought forward". Unset = off. */
  carryForward?: boolean;
  /** Fix 104: most item rows on one page; 0 / unset = fill the page. */
  maxRows?: number;
  /** Fix 104: fewest item rows kept beside the totals on the last page (1 to 10); unset = 3. */
  minLastRows?: number;
  headerLabels?: Partial<Record<InvoiceTableCol, { en?: string; ar?: string }>>;
  headerWidths?: Partial<Record<InvoiceTableCol, number>>;
  /** Fix 439: fonts, footer line, margins / letterhead paper; every part has its own switch, all off by default. */
  pageExtras?: PageExtras;
  /** Fix 440: own column order (switch + order). The text columns stay before the figures so the totals line up. */
  colOrderOn?: boolean;
  colOrder?: InvoiceTableCol[];
  /** Fix 440: one extra column after Description (switch + what it shows). Heading = headerLabels.extra. */
  extraColOn?: boolean;
  extraColSource?: ExtraColSource;
};

/** Fix 440: what the extra column prints on each line. */
export type ExtraColSource = "blank" | "hs" | "nameAr" | "code";
export const EXTRA_COL_SOURCES: { id: ExtraColSource; label: string; en: string; ar: string }[] = [
  { id: "blank", label: "Empty (to write on the paper)", en: "Remarks", ar: "ملاحظات" },
  { id: "hs", label: "HS code of the item", en: "HS Code", ar: "رمز HS" },
  { id: "nameAr", label: "Arabic name of the item", en: "Arabic name", ar: "الاسم بالعربية" },
  { id: "code", label: "Item code", en: "Item code", ar: "رمز الصنف" },
];
/** Text columns (before the figures) and figure columns. Own order moves a column only inside its group. */
export const TEXT_COLS: InvoiceTableCol[] = ["sn", "partNo", "desc", "extra"];
export const ALL_TABLE_COLS: InvoiceTableCol[] = ["sn", "partNo", "desc", "extra", "qty", "unit", "unitPrice", "amount", "vatPct", "vat", "totalAmount"];

/** Fix 440: the visible columns in the saved order (text columns first, then figures); unknown names are ignored. */
export function orderTableCols(cols: InvoiceTableCol[], order: InvoiceTableCol[] | undefined): InvoiceTableCol[] {
  if (!order || !order.length) return cols;
  // a column the saved order does not know yet (the extra column turned on later) goes right after Description
  if (!order.includes("extra") && cols.includes("extra")) {
    const at = order.indexOf("desc");
    order = at < 0 ? [...order, "extra"] : [...order.slice(0, at + 1), "extra", ...order.slice(at + 1)];
  }
  const rank = (c: InvoiceTableCol) => {
    const at = order.indexOf(c);
    return at < 0 ? order.length + cols.indexOf(c) : at;
  };
  const text = cols.filter((c) => TEXT_COLS.includes(c)).sort((a, b) => rank(a) - rank(b));
  const figs = cols.filter((c) => !TEXT_COLS.includes(c)).sort((a, b) => rank(a) - rank(b));
  return [...text, ...figs];
}

function parseColOrder(raw: unknown): InvoiceTableCol[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: InvoiceTableCol[] = [];
  for (const c of raw) if (ALL_TABLE_COLS.includes(c as InvoiceTableCol) && !out.includes(c as InvoiceTableCol)) out.push(c as InvoiceTableCol);
  return out.length ? out : undefined;
}

export const INVOICE_COL_LABELS = {
  partNo: { en: "Part No.", ar: "رقم القطعة" },
  description: { en: "Description", ar: "البيان" },
  qty: { en: "Qty", ar: "الكمية" },
  unitPrice: { en: "Rate", ar: "السعر" },
  amount: { en: "NET", ar: "الصافي" },
  vat: { en: "VAT 5%", ar: "الضريبة 5%" },
  totalAmount: { en: "GROSS", ar: "الإجمالي" },
} as const;

export type InvoiceTableCol = "sn" | "partNo" | "desc" | "extra" | "qty" | "unit" | "unitPrice" | "amount" | "vatPct" | "vat" | "totalAmount";

export function layoutNativeCols(chosen: InvoiceLayout): {
  partNo: boolean;
  qty: boolean;
  unitPrice: boolean;
  amount: boolean;
  vat: boolean;
  totalAmount: boolean;
} {
  const layout = drawnLayout(chosen);
  return {
    partNo: layout === "zoho",
    qty: true,
    unitPrice: true,
    amount: true,
    vat: true,
    totalAmount: layout === "tally2" || isNewCw(layout),
  };
}

export function effectiveInvoiceCols(
  chosen: InvoiceLayout,
  opts: InvoicePrintOpts,
  mode?: { voucher?: boolean; hideQty?: boolean },
) {
  const native = layoutNativeCols(chosen);
  const pick = (explicit: boolean | undefined, fallback: boolean) =>
    typeof explicit === "boolean" ? explicit : fallback;
  const cols = {
    partNo: pick(opts.colPartNo, native.partNo),
    qty: pick(opts.colQty, native.qty),
    unitPrice: pick(opts.colUnitPrice, native.unitPrice),
    amount: pick(opts.colAmount, native.amount),
    vat: pick(opts.colVat, native.vat),
    totalAmount: pick(opts.colTotalAmount, native.totalAmount),
  };
  if (mode?.hideQty) cols.qty = false;
  if (mode?.voucher) {
    cols.partNo = false;
    cols.unitPrice = false;
    cols.vat = false;
    cols.totalAmount = false;
  }
  return cols;
}

export function invoiceTableCols(
  chosen: InvoiceLayout,
  opts: InvoicePrintOpts,
  mode?: { voucher?: boolean; hideQty?: boolean; deliveryNote?: boolean },
): InvoiceTableCol[] {
  const layout = drawnLayout(chosen);
  if (mode?.deliveryNote) {
    const sn = opts.colSn !== false;
    return sn ? ["sn", "desc", "qty"] : ["desc", "qty"];
  }
  const cols = effectiveInvoiceCols(layout, opts, mode);
  const out: InvoiceTableCol[] = [];
  if (opts.colSn !== false) out.push("sn");
  if (cols.partNo) out.push("partNo");
  out.push("desc");
  // Fix 440: the extra column (not on receipts / payments)
  if (!mode?.voucher && opts.extraColOn === true) out.push("extra");
  if (cols.qty) out.push("qty");
  if (!mode?.voucher && opts.colUnit === true) out.push("unit");
  if (cols.unitPrice) out.push("unitPrice");
  if (layout === "zoho") {
    if (!mode?.voucher && opts.colVatPct === true) out.push("vatPct");
    if (cols.vat) out.push("vat");
    if (cols.amount) out.push("amount");
    if (cols.totalAmount) out.push("totalAmount");
  } else {
    if (cols.amount) out.push("amount");
    if (!mode?.voucher && opts.colVatPct === true) out.push("vatPct");
    if (cols.vat) out.push("vat");
    if (cols.totalAmount) out.push("totalAmount");
  }
  return opts.colOrderOn === true ? orderTableCols(out, opts.colOrder) : out;
}

export function effectiveInvoiceFields(chosen: InvoiceLayout, opts: InvoicePrintOpts) {
  const layout = drawnLayout(chosen);
  return {
    subtotal: typeof opts.showSubtotal === "boolean" ? opts.showSubtotal : true,
    taxable: typeof opts.showTaxable === "boolean" ? opts.showTaxable : layout !== "zoho",
    vatTotal: typeof opts.showVatTotal === "boolean" ? opts.showVatTotal : true,
    words: typeof opts.showWords === "boolean" ? opts.showWords : true,
  };
}

export const DEFAULT_PRINT_OPTS: InvoicePrintOpts = {
  logo: true,
  companyName: true,
  address: true,
  email: true,
  phone: true,
  trn: true,
  repeatHeader: true,
  terms: true,
  notes: true,
  received: false,
  delivered: false,
  signCompany: true,
  signCustomer: true,
  original: false,
  expandTable: true,
  signText: "Authorized Signature",
  custSignText: "Customer Signature",
  custSignX: 0,
  custSignY: 0,
  signX: 0,
  signY: 0,
  itemFontPt: 11,
  totalsFontPt: 12,
};

export const BORDER_MM_MIN = 0.2;
export const BORDER_MM_MAX = 1;
export const BORDER_MM_DEFAULT = 0.3;
export const MAX_ROWS_MIN = 5;
export const MAX_ROWS_MAX = 60;
export const MIN_LAST_ROWS_MIN = 1;
export const MIN_LAST_ROWS_MAX = 10;
export const MIN_LAST_ROWS_DEFAULT = 3;

/** Border thickness in millimetres: 0.20 to 1.00 in steps of 0.05; unset or not a number = 0.30. */
export function asBorderMm(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (v == null || v === "" || !Number.isFinite(n)) return BORDER_MM_DEFAULT;
  return Math.round(Math.min(BORDER_MM_MAX, Math.max(BORDER_MM_MIN, n)) * 20) / 20;
}

/**
 * The printing engine (Chromium) draws a border in whole pixels, so a width such as 0.3 mm and 0.4 mm cannot differ: it is
 * 1 px (0.26 mm), 2 px (0.53 mm), 3 px (0.79 mm) or 4 px (1.06 mm). The chosen millimetres are therefore turned into the
 * nearest whole number of pixels, the same on screen and on paper.
 */
export function borderPx(mm: unknown): number {
  return Math.max(1, Math.round((asBorderMm(mm) * 96) / 25.4));
}
/** The width the sheet really prints, millimetres (two decimals). */
export function borderPrintedMm(mm: unknown): number {
  return Math.round(((borderPx(mm) * 25.4) / 96) * 100) / 100;
}
/** CSS value of the sheet's --inv-line variable. */
export function borderCss(mm: unknown): string {
  return `${borderPx(mm)}px`;
}

/** Fewest item rows kept beside the totals on the last page: 1 to 10, default 3. */
export function asMinLastRows(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return MIN_LAST_ROWS_DEFAULT;
  return Math.min(MIN_LAST_ROWS_MAX, Math.max(MIN_LAST_ROWS_MIN, Math.round(n)));
}

/** Most item rows on one page: 0 = automatic (fill the page); otherwise 5 to 60. */
export function asMaxRows(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (v == null || v === "" || !Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_ROWS_MAX, Math.max(MAX_ROWS_MIN, Math.round(n)));
}

export function asFontPt(v: unknown, fallback = 11): number {
  if (v == null || v === "") return fallback;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  const rounded = Math.round(n * 2) / 2;
  return Math.max(7, Math.min(18, rounded));
}

export function sizeToItemPt(size: InvoiceTextSize): number {
  if (size === "vsmall") return 8;
  if (size === "small") return 9;
  if (size === "medium") return 10;
  if (size === "xlarge") return 12;
  return 11;
}

export function sizeToTotalsPt(size: InvoiceTextSize): number {
  if (size === "vsmall") return 9;
  if (size === "small") return 10;
  if (size === "medium") return 11;
  if (size === "xlarge") return 14;
  return 12;
}

function parseHeaderLabelMap(raw: unknown): InvoicePrintOpts["headerLabels"] {
  if (!raw || typeof raw !== "object") return undefined;
  const out: NonNullable<InvoicePrintOpts["headerLabels"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const row = value as { en?: unknown; ar?: unknown };
    out[key as InvoiceTableCol] = { en: String(row.en || "").slice(0, 40), ar: String(row.ar || "").slice(0, 40) };
  }
  return out;
}

function parseHeaderWidthMap(raw: unknown): InvoicePrintOpts["headerWidths"] {
  if (!raw || typeof raw !== "object") return undefined;
  const out: NonNullable<InvoicePrintOpts["headerWidths"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) out[key as InvoiceTableCol] = n;
  }
  return out;
}

export function parsePrintOpts(raw: unknown): InvoicePrintOpts {
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (raw && typeof raw === "object") {
    parsed = raw as Record<string, unknown>;
  }
  const b = (k: keyof InvoicePrintOpts, fallback: boolean) =>
    typeof parsed[k] === "boolean" ? (parsed[k] as boolean) : fallback;
  const n = (k: keyof InvoicePrintOpts, fallback: number) => {
    const v = parsed[k];
    const num = typeof v === "number" ? v : Number(v);
    return Number.isFinite(num) ? num : fallback;
  };
  const optB = (k: keyof InvoicePrintOpts): boolean | undefined =>
    typeof parsed[k] === "boolean" ? (parsed[k] as boolean) : undefined;
  return {
    logo: b("logo", true),
    companyName: b("companyName", true),
    address: b("address", true),
    email: b("email", true),
    phone: b("phone", true),
    trn: b("trn", true),
    repeatHeader: b("repeatHeader", true),
    terms: b("terms", true),
    notes: b("notes", true),
    received: b("received", false),
    hideReceivedStamp: b("hideReceivedStamp", false),
    delivered: b("delivered", false),
    signCompany: b("signCompany", true),
    signCustomer: b("signCustomer", true),
    original: b("original", false),
    expandTable: b("expandTable", true),
    expandModern: optB("expandModern"),
    showTotalTop: optB("showTotalTop"),
    fitNumbers: b("fitNumbers", true),
    numberGapPt: fitGapPt(parsed.numberGapPt),
    signText: typeof parsed.signText === "string" && parsed.signText.trim() ? parsed.signText : DEFAULT_PRINT_OPTS.signText,
    custSignText:
      typeof parsed.custSignText === "string" && parsed.custSignText.trim()
        ? parsed.custSignText
        : DEFAULT_PRINT_OPTS.custSignText,
    custSignX: n("custSignX", 0),
    custSignY: n("custSignY", 0),
    signX: n("signX", 0),
    signY: n("signY", 0),
    itemFontPt: parsed.itemFontPt == null || parsed.itemFontPt === "" ? 0 : asFontPt(parsed.itemFontPt, 0),
    totalsFontPt: parsed.totalsFontPt == null || parsed.totalsFontPt === "" ? 0 : asFontPt(parsed.totalsFontPt, 0),
    colSn: optB("colSn"),
    colPartNo: optB("colPartNo"),
    colQty: optB("colQty"),
    colUnit: optB("colUnit"),
    colUnitPrice: optB("colUnitPrice"),
    colAmount: optB("colAmount"),
    colVatPct: optB("colVatPct"),
    colVat: optB("colVat"),
    colTotalAmount: optB("colTotalAmount"),
    showSubtotal: optB("showSubtotal"),
    showTaxable: optB("showTaxable"),
    showVatTotal: optB("showVatTotal"),
    showWords: optB("showWords"),
    showPlaceOfSupply: optB("showPlaceOfSupply"),
    showDoNo: typeof parsed.showDoNo === "boolean" ? parsed.showDoNo : true,
    showPoNo: typeof parsed.showPoNo === "boolean" ? parsed.showPoNo : true,
    showTime: optB("showTime"),
    showDueDate: optB("showDueDate"),
    showWebsite: optB("showWebsite"),
    gstTaxDisplay: parsed.gstTaxDisplay === "combined" ? "combined" : parsed.gstTaxDisplay === "expanded" ? "expanded" : undefined,
    gstTaxSummary: optB("gstTaxSummary"),
    gstShowQr: optB("gstShowQr"),
    gstCopyLabel: typeof parsed.gstCopyLabel === "string" ? gstText(parsed.gstCopyLabel, 40) : undefined,
    gstDeclaration: typeof parsed.gstDeclaration === "string" ? gstText(parsed.gstDeclaration, 600, true) : undefined,
    gstCopySet: parsed.gstCopySet === "two" || parsed.gstCopySet === "three" ? parsed.gstCopySet : undefined,
    gstEwaySheet: optB("gstEwaySheet"),
    gstHideQtyRate: optB("gstHideQtyRate"),
    gstView: parsed.gstView && typeof parsed.gstView === "object" ? parseGstView(parsed.gstView) : undefined,
    borderMm: asBorderMm(parsed.borderMm),
    sigLastOnly: typeof parsed.sigLastOnly === "boolean" ? parsed.sigLastOnly : true,
    stampLastOnly: typeof parsed.stampLastOnly === "boolean" ? parsed.stampLastOnly : true,
    carryForward: typeof parsed.carryForward === "boolean" ? parsed.carryForward : false,
    maxRows: asMaxRows(parsed.maxRows),
    minLastRows: asMinLastRows(parsed.minLastRows),
    headerLabels: parseHeaderLabelMap(parsed.headerLabels),
    headerWidths: parseHeaderWidthMap(parsed.headerWidths),
    pageExtras: parsed.pageExtras && typeof parsed.pageExtras === "object" ? parsePageExtras(parsed.pageExtras) : undefined,
    colOrderOn: optB("colOrderOn"),
    colOrder: parseColOrder(parsed.colOrder),
    paidStamp: parsed.paidStamp && typeof parsed.paidStamp === "object" ? parsePaidStamp(parsed.paidStamp) : undefined,
    extraColOn: optB("extraColOn"),
    extraColSource: EXTRA_COL_SOURCES.some((x) => x.id === parsed.extraColSource) ? (parsed.extraColSource as ExtraColSource) : undefined,
  };
}

export function asLayout(v: unknown): InvoiceLayout {
  const s = String(v || "");
  if (s === "uae") return "zoho";
  if (REPLACED_LAYOUTS[s]) return REPLACED_LAYOUTS[s];
  return INVOICE_LAYOUTS.some((x) => x.id === s) ? (s as InvoiceLayout) : "tally";
}

/** Fix 90: a country's books use only that country's layouts: GST layouts for India, the others for every other country. */
export function layoutAllowed(id: string, india: boolean, general = false): boolean {
  const opt = INVOICE_LAYOUTS.find((x) => x.id === id);
  if (!opt) return !india && !general;
  // Fix 641: a General company uses only the General layouts; UAE and India never see them.
  if (general) return Boolean(opt.general);
  return india ? Boolean(opt.india) : !opt.india && !opt.general;
}

/** The layout a company really uses: a saved layout of another country's kind is replaced by this country's default (nothing is changed in the database). */
export function layoutForBooks(layout: InvoiceLayout, india: boolean, general = false): InvoiceLayout {
  return layoutAllowed(layout, india, general) ? layout : general ? "gen-classic" : india ? "gst-sample1" : "tally";
}

export function asTextSize(v: unknown): InvoiceTextSize {
  const s = String(v || "");
  return INVOICE_SIZES.some((x) => x.id === s) ? (s as InvoiceTextSize) : "large";
}

export function asLang(v: unknown): InvoiceLang {
  const s = String(v || "");
  return INVOICE_LANGS.some((x) => x.id === s) ? (s as InvoiceLang) : "both";
}

export function asAccent(v: unknown): string {
  const s = String(v || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : "#0e7c7b";
}

export function currencyMarkUrl(symbol?: string | null, currency?: string | null): string {
  const s = (symbol || "").trim();
  // Fix 115: "none" prints no mark; "text:<symbol>" prints that symbol as text (both chosen from the currency symbol list)
  if (s === "none") return "";
  if (s.startsWith("text:")) return s;
  // India: the rupee mark, unless a custom mark was chosen
  if (String(currency || "").trim().toUpperCase() === "INR" && (!s || s === "AED" || s === "/dirham.svg" || s === "INR" || s === "₹" || s === "Rs")) return "/rupee.svg";
  if (!s || s === "AED" || s === "Dh" || s === "Dhs" || s === "د.إ") return "/dirham.svg";
  return s;
}

export function asTopMm(v: unknown): number {
  const n = typeof v === "number" ? v : parseInt(String(v ?? "0"), 10);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(40, Math.round(n)));
}

export function caption(lang: InvoiceLang, en: string, ar: string): string {
  if (lang === "en" || en === ar) return en;
  if (lang === "ar") return ar;
  return `${en} / ${ar}`;
}

export function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export type PrintLine = {
  description: string;
  extraDesc?: string;
  nameAr?: string;
  code?: string;
  unit?: string;
  /** VAT percent for this line, such as 5. Null prints nothing. */
  vatRate?: number | null;
  /** India GST: HSN / SAC of the item. */
  hsnCode?: string;
  /** India GST: the stored tax of this line by component (CGST 9% ...), for the tax summary. */
  taxParts?: { component: string; rate: number | null; taxable: number; amount: number }[];
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
};

export type VoucherAllocation = { documentId: string; documentNo: string; date: string; total: number | null; allocated: number; remainingBalance?: number; currentBalance?: number };

export type PrintDoc = {
  /** Fix 651 (General): the language / tax names / title the document was first issued with (JSON), and the print date format. */
  issueSnapshot?: string;
  dateFmt?: string;
  quotation?: import("./quotation").QuotationDetails;
  receivedInFull?: boolean;
  /** Fix 673: date printed on the PAID stamp = last receipt date (invoice date when paid at the sale). */
  paidOn?: string;
  validUntil?: string;
  preparedBy?: string;
  voucher?: { method: string; account: string; chequeNo: string; chequeDate: string; bankName: string; description: string; allocations: VoucherAllocation[]; partyBalance?: number; partyBefore?: number; /** Fix 766: print one amount (Total settlement), no discount line. */ simple?: boolean; /** Fix 957: taxes kept back, a part of `discount`. */ withheld?: Array<{ name: string; amount: number; cert: string }>; /** Fix 772: who made the voucher and when (ISO time), printed by the professional look. */ preparedBy?: string; preparedAt?: string };
  no: string;
  date: string;
  doNo?: string;
  poNo?: string;
  invoiceNo?: string;
  /** Date of the tax invoice this credit or debit note corrects. */
  invoiceDate?: string;
  /** Gross value of that original invoice, so a credit note can show original, corrected and difference. */
  invoiceTotal?: number;
  /** Supply value before this note, after earlier credits, excluding tax and round-off. */
  invoiceSupplyValue?: number;
  supplyDifference?: number;
  terms?: string;
  customerName: string;
  customerNameAr?: string;
  customerCode?: string;
  customerPhone?: string;
  customerTrn?: string;
  customerAddress?: string;
  subtotal: number;
  discount: number;
  vatAmount: number;
  totalAmount: number;
  notes?: string;
  roundOffAmount?: number;
  totalBeforeRoundOff?: number;
  /** Printed only when Invoice Design has turned Place of Supply on. */
  placeOfSupplyName?: string;
  /** India GST: the state code of the place of supply ("24"), printed beside its name. */
  placeOfSupplyCode?: string;
  /** Omitted when the document is still 5%, so the VAT 5% label stays as it is. */
  vatRatePct?: number;
  /** When the document was first saved (ISO). Trade prints its time when Show Time is on. */
  createdAt?: string;
  /** Fix 484: saved invoice due date (YYYY-MM-DD). Display only; empty = On Receipt. */
  dueDate?: string;
  /** India GST (Fix 88): why the saved GST details of this invoice cannot be printed as a final document. */
  integrityIssues?: string[];
  /** India GST: a reverse-charge document ("Reverse charge: Yes" on the Professional layout). */
  reverseCharge?: boolean;
  /** Fix 100: India export / SEZ type of the invoice; its statement is printed with the declaration. */
  supplyType?: string;
  /** Fix 357: India GST ship-to, transport, e-way bill and e-invoice (IRN, Ack, signed QR) fields of the invoice. */
  gstExtra?: GstExtra;
  /** Tax by component (India GST: "CGST 9%", "SGST 9%" ...). When present the totals show these rows in place of the single VAT row. */
  taxLines?: { label: string; amount: number }[];
  /** Fix 954: heading of the tax amount column of a General document whose lines have several rates or taxes. */
  taxHead?: string;
  items: PrintLine[];
};

export function samplePrintDoc(length: "short" | "long" = "long"): PrintDoc {
  const extras: Array<{ description: string; extraDesc: string; quantity: number; unitPrice: number }> = [
    { description: "20\" Sediment Filter", extraDesc: "5 micron", quantity: 2, unitPrice: 28 },
    { description: "Carbon Filter Cartridge", extraDesc: "", quantity: 2, unitPrice: 35 },
    { description: "RO Membrane 4040", extraDesc: "", quantity: 1, unitPrice: 480 },
    { description: "RO Plant Service Visit", extraDesc: "", quantity: 1, unitPrice: 350 },
    { description: "UV Sterilizer 16W", extraDesc: "", quantity: 1, unitPrice: 210 },
    { description: "High Pressure Pump 1.5HP", extraDesc: "", quantity: 1, unitPrice: 1250 },
    { description: "20\" Sediment Filter", extraDesc: "", quantity: 1, unitPrice: 28 },
    { description: "Carbon Filter Cartridge", extraDesc: "", quantity: 1, unitPrice: 35 },
    { description: "RO Membrane 4040", extraDesc: "", quantity: 1, unitPrice: 480 },
    { description: "RO Plant Service Visit", extraDesc: "", quantity: 1, unitPrice: 350 },
    { description: "UV Sterilizer 16W", extraDesc: "", quantity: 1, unitPrice: 210 },
    { description: "Float switch", extraDesc: "", quantity: 1, unitPrice: 45 },
  ];
  const core: PrintLine[] = [
    {
      description: "Reverse osmosis system",
      extraDesc: "Skid-mounted 500 GPD",
      nameAr: "نظام تناضح عكسي",
      quantity: 1,
      unit: "NOS",
      vatRate: 5,
      unitPrice: 2800,
      amount: 2800,
      vatAmount: 140,
    },
    {
      description: "Filter cartridge set",
      extraDesc: "PP + carbon",
      nameAr: "طقم خراطيش فلتر",
      quantity: 4,
      unit: "NOS",
      vatRate: 5,
      unitPrice: 85,
      amount: 340,
      vatAmount: 17,
    },
    {
      description: "Annual service visit",
      extraDesc: "",
      nameAr: "زيارة صيانة سنوية",
      quantity: 2,
      unit: "NOS",
      vatRate: 5,
      unitPrice: 530,
      amount: 1060,
      vatAmount: 53,
    },
  ];
  const extraLines: PrintLine[] = extras.map((it) => {
    const amount = it.quantity * it.unitPrice;
    return { ...it, unit: "NOS", vatRate: 5, amount, vatAmount: Math.round(amount * 5) / 100 };
  });
  const items = length === "short" ? core : [...core, ...extraLines];
  const subtotal = items.reduce((n, it) => n + it.amount, 0);
  const vatAmount = items.reduce((n, it) => n + it.vatAmount, 0);
  return {
    no: "2026/0004",
    date: "2026-03-18",
    createdAt: "2026-03-18T07:08:00.000Z",
    doNo: "DO-118",
    poNo: "PO-4421",
    placeOfSupplyName: "Ajman",
    terms: "AS AGREED",
    customerName: "Sample Harbour Hotel",
    customerNameAr: "فندق عجمان بيرل",
    customerCode: "A101",
    customerPhone: "06 745 1100",
    customerTrn: "100112233400003",
    customerAddress: "Corniche Road, Ajman",
    subtotal,
    discount: 0,
    vatAmount,
    totalAmount: subtotal + vatAmount,
    notes: "Delivery to loading bay 2.",
    items,
  };
}

export function themeFromSettings(settings: Setting | null | undefined) {
  return {
    layout: asLayout(settings?.invoice_design),
    size: asTextSize(settings?.invoice_text_size),
    companySize: asTextSize(settings?.invoice_company_size),
    titleSize: asTextSize(settings?.invoice_title_size),
    accent: asAccent(settings?.invoice_accent),
    lang: asLang(settings?.invoice_lang),
    topMm: asTopMm(settings?.invoice_top_mm),
    opts: parsePrintOpts(settings?.invoice_print_opts),
  };
}

const DRAFT_KEY = "sjmr.invoice-design";
export const DESIGN_EVENT = "sjmr-design";

type DesignFields = {
  invoice_design: string;
  invoice_text_size: string;
  invoice_company_size: string;
  invoice_title_size: string;
  invoice_accent: string;
  invoice_lang: string;
  invoice_top_mm: number;
  invoice_print_opts: string;
};
export type DesignDraft = DesignFields & {
  /** Fix 780: when this copy was written (ms). A copy with no time, or older than DESIGN_DRAFT_MAX_MS, is ignored. */
  at?: number;
};

/** Fix 780: the design saves itself a moment after each change, so the copy kept in this browser only bridges that moment.
 * An older copy must never override the company design saved on the main PC (it did on a phone that once opened Invoice Design). */
export const DESIGN_DRAFT_MAX_MS = 3 * 60 * 1000;
export function draftIsFresh(d: Pick<DesignDraft, "at"> | null | undefined, now: number = Date.now()): boolean {
  return typeof d?.at === "number" && Number.isFinite(d.at) && now - d.at >= -60_000 && now - d.at <= DESIGN_DRAFT_MAX_MS;
}

export function writeDesignDraft(settings: Pick<Setting, keyof DesignFields>) {
  if (typeof window === "undefined") return;
  const draft: DesignDraft = {
    invoice_design: asLayout(settings.invoice_design),
    invoice_text_size: asTextSize(settings.invoice_text_size),
    invoice_company_size: asTextSize(settings.invoice_company_size),
    invoice_title_size: asTextSize(settings.invoice_title_size),
    invoice_accent: asAccent(settings.invoice_accent),
    invoice_lang: asLang(settings.invoice_lang),
    invoice_top_mm: asTopMm(settings.invoice_top_mm),
    invoice_print_opts: typeof settings.invoice_print_opts === "string" ? settings.invoice_print_opts : JSON.stringify(parsePrintOpts(settings.invoice_print_opts)),
    at: Date.now(),
  };
  const raw = JSON.stringify(draft);
  try {
    localStorage.setItem(DRAFT_KEY, raw);
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.setItem(DRAFT_KEY, raw);
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new Event(DESIGN_EVENT));
  } catch {
    /* ignore */
  }
}

export function readDesignDraft(): DesignDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw =
      sessionStorage.getItem(DRAFT_KEY) ||
      localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DesignDraft;
    if (!parsed || !parsed.invoice_design) return null;
    if (!draftIsFresh(parsed)) {
      // an old copy: forget it, the company design saved on the main PC is the one to use
      try {
        for (const key of [DRAFT_KEY]) {
          sessionStorage.removeItem(key);
          localStorage.removeItem(key);
        }
      } catch {
        /* ignore */
      }
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Overlay the last designer choice onto saved settings so print matches the preview.
 * Company master fields stay on Company profile — never from the design draft. */
export function applyDesignDraft(settings: Setting): Setting {
  const d = readDesignDraft();
  if (!d) return settings;
  return {
    ...settings,
    invoice_design: asLayout(d.invoice_design),
    invoice_text_size: asTextSize(d.invoice_text_size),
    invoice_company_size: asTextSize(d.invoice_company_size),
    invoice_title_size: asTextSize(d.invoice_title_size || settings.invoice_title_size),
    invoice_accent: asAccent(d.invoice_accent),
    invoice_lang: asLang(d.invoice_lang),
    invoice_top_mm: asTopMm(d.invoice_top_mm),
    invoice_print_opts: d.invoice_print_opts || settings.invoice_print_opts,
    // Fix 115: the currency symbol belongs to the company (Settings), not to a saved design
    currency_symbol: settings.currency_symbol,
  };
}


