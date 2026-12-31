/**
 * Fix 641: how a General company's documents print. Every print path (sheet, page plan, preview, PDF) passes the settings through
 * generalPrintSettings, so a General company prints in English with its own tax name, and a company with no tax prints no tax
 * column and no tax total, and no tax number unless Invoice Design shows it on purpose. UAE and India settings pass unchanged.
 */
import { parseGeneralTax } from "./tax/packs/gen/profile.ts";
import type { Setting } from "./types.ts";
import { formatGenDate, joinFooter, parseGeneralPrint, parseIssueSnapshot, profileFooterText } from "./general-print-profile.ts";
import { parsePageExtras } from "./page-extras.ts";

// CE Fix 6: always hidden without tax. A new company, and every save of Invoice Design, stores these as "on", so a stored "on" is no choice.
const NO_TAX_HIDDEN = ["colVat", "colVatPct", "showVatTotal", "showTaxable"] as const;

export function isGeneralBooks(settings: Pick<Setting, "tax_regime"> | null | undefined): boolean {
  return String(settings?.tax_regime || "").toUpperCase() === "GEN";
}

/** The tax name printed on documents: the General company's own, else VAT. */
export function printTaxName(settings: Pick<Setting, "tax_regime" | "general_tax"> | null | undefined): string {
  return isGeneralBooks(settings) ? parseGeneralTax(settings?.general_tax).taxName : "VAT";
}

function readOpts(raw: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Fix 644: a document saved with tax (its own figures) prints its tax, whatever the tax setup says today. */
export function docHasTax(doc: { vatAmount?: unknown } | null | undefined): boolean {
  return Math.abs(Number(doc?.vatAmount || 0)) > 0.000001;
}

export function generalPrintSettings<T extends Setting>(settings: T, doc?: { vatAmount?: unknown; issueSnapshot?: unknown } | null): T {
  if (!isGeneralBooks(settings)) return settings;
  const setup = parseGeneralTax(settings.general_tax);
  // Fix 645: English unless the company switched Arabic on for General documents (an older shared language never turns it on)
  const out: T = { ...settings, invoice_lang: (settings as { general_arabic?: boolean }).general_arabic === true ? settings.invoice_lang : "en" };
  // Fix 651: a document reprints with the language, tax name, tax number label and title it was first issued with
  const snap = parseIssueSnapshot(doc?.issueSnapshot);
  if (snap?.lang) out.invoice_lang = snap.lang as T["invoice_lang"];
  if (snap?.taxName || snap?.taxIdLabel) {
    let raw: Record<string, unknown> = {};
    try {
      const v = JSON.parse(String(settings.general_tax || "{}"));
      if (v && typeof v === "object" && !Array.isArray(v)) raw = v as Record<string, unknown>;
    } catch {
      raw = {};
    }
    if (snap.taxName) raw.taxName = snap.taxName;
    if (snap.taxIdLabel) raw.taxIdLabel = snap.taxIdLabel;
    out.general_tax = JSON.stringify(raw);
  }
  if (snap?.title) out.invoice_title_en = snap.title;
  // Fix 651: the registration number and the legal note print in the footer line (the page plan counts it)
  const extra = profileFooterText(parseGeneralPrint(settings.general_print));
  if (extra) {
    const opts = readOpts(out.invoice_print_opts);
    const px = parsePageExtras(opts.pageExtras);
    opts.pageExtras = { ...px, footer: true, footerText: joinFooter(px.footer ? px.footerText : "", extra), pageNo: px.footer ? px.pageNo : false };
    out.invoice_print_opts = JSON.stringify(opts);
  }
  // Modern and Corporate are drawn by the Corporate sheet, which shows a Part No. column by itself: a General company starts without it.
  if (["gen-modern", "gen-corporate"].includes(String(settings.invoice_design || ""))) {
    const opts = readOpts(out.invoice_print_opts); // CE Fix 23: with the footer line set above
    if (typeof opts.colPartNo !== "boolean") {
      opts.colPartNo = false;
      out.invoice_print_opts = JSON.stringify(opts);
    }
  }
  if (!setup.taxOn && !docHasTax(doc)) {
    const opts = readOpts(out.invoice_print_opts);
    for (const key of NO_TAX_HIDDEN) opts[key] = false;
    if (typeof opts.trn !== "boolean") opts.trn = false;
    // without tax NET and GROSS are the same figure: one column, headed Amount unless the company named it
    if (opts.colAmount !== false) opts.colTotalAmount = false;
    const labels = (opts.headerLabels && typeof opts.headerLabels === "object" ? opts.headerLabels : {}) as Record<string, { en?: string; ar?: string } | undefined>;
    const col = opts.colAmount !== false ? "amount" : "totalAmount";
    opts.headerLabels = { ...labels, [col]: { en: labels[col]?.en || "Amount", ar: labels[col]?.ar || "المبلغ" } };
    out.invoice_print_opts = JSON.stringify(opts);
    const title = String(settings.invoice_title_en || "").trim().toUpperCase();
    if (!title || title === "TAX INVOICE") out.invoice_title_en = "INVOICE";
  }
  return out;
}

/** The tax number label printed: the General company's own (for example TIN), else null (the pack's label is used). */
export function printTaxIdLabel(settings: Pick<Setting, "tax_regime" | "general_tax"> | null | undefined): string | null {
  return isGeneralBooks(settings) ? parseGeneralTax(settings?.general_tax).taxIdLabel : null;
}

/** A General company with no tax prints no customer or supplier tax number either (the page plan counts the same lines). */
export function generalPrintDoc<D extends { customerTrn?: string | null; vatAmount?: unknown; dateFmt?: string }>(settings: Pick<Setting, "tax_regime" | "general_tax" | "general_print">, doc: D): D {
  if (!isGeneralBooks(settings)) return doc;
  // Fix 651: the date format of the print profile travels with the document (the sheet prints doc dates with it)
  const fmt = parseGeneralPrint(settings.general_print).dateFormat;
  const dated = fmt === "dmy" ? doc : { ...doc, dateFmt: fmt };
  if (parseGeneralTax(settings.general_tax).taxOn || !dated.customerTrn || docHasTax(dated)) return dated;
  return { ...dated, customerTrn: "" };
}

/** Fix 651: a document date as printed: the General print profile's format, else the usual 31/12/2026. */
export function printDocDate(doc: { dateFmt?: string } | null | undefined, value: string | null | undefined): string {
  return formatGenDate(value, (doc?.dateFmt as Parameters<typeof formatGenDate>[1]) || "dmy");
}

/** Fix 651: "Total" or, when the print profile asks for it, "Total KES" (General companies only). */
export function generalTotalLabel(settings: Pick<Setting, "tax_regime" | "general_print" | "currency"> | null | undefined): string {
  if (!isGeneralBooks(settings) || !parseGeneralPrint(settings?.general_print).isoOnTotal || !settings?.currency) return "Total";
  return `Total ${String(settings.currency).toUpperCase()}`;
}

/**
 * Fix 657: the Invoice Design preview sample of a General company carries the company's own tax: no tax at all when its tax is
 * off (the sample used to show 5% amounts under a "Tax 0%" heading with no tax line in the totals), else its usual rate.
 * UAE and India samples pass unchanged.
 */
export function generalSampleDoc<D extends { items: Array<{ amount: number; vatRate?: number | null; vatAmount: number }>; subtotal: number; discount?: number; vatAmount: number; totalAmount: number; vatRatePct?: number }>(
  settings: Pick<Setting, "tax_regime" | "general_tax"> | null | undefined,
  doc: D,
): D {
  if (!isGeneralBooks(settings)) return doc;
  const setup = parseGeneralTax(settings?.general_tax);
  const rate = setup.taxOn ? Math.max(0, Number(setup.defaultRatePct) || 0) : 0;
  const items = doc.items.map((it) => ({ ...it, vatRate: rate, vatAmount: Math.round(it.amount * rate) / 100 }));
  const vatAmount = Math.round(items.reduce((n, it) => n + it.vatAmount, 0) * 100) / 100;
  return { ...doc, items, vatAmount, vatRatePct: rate, totalAmount: Math.round((doc.subtotal - Number(doc.discount || 0) + vatAmount) * 100) / 100 };
}
