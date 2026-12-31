import { PaidStamp } from "./received-stamp";
import { paidRoomMm, paidStampShown, PAID_DEFAULTS } from "@/lib/paid-stamp";
import { QuotationProfessionalPrint } from "./quotation-professional-print";
import { quotationExportModel } from "@/lib/quotation-export-model";
import { quotationPages } from "@/lib/quotation-pages";
import { VoucherPrintSheet, planVoucherPages } from "@/components/voucher-print";
import { spellNumber } from "@/lib/spell-number";
import { knownCurrency } from "@/lib/currency";
import { CurrencyMark } from "@/components/currency-mark";
import { currencyDisplay, symbolVisible, type MoneyRole } from "@/lib/currency-display";
import { markTextLength, parseMark } from "@/lib/currency-mark";
import { capNeedEm, fitColumnWidths, headingEm, moneyEm, textEm, usedEmForPct, TABLE_MM, type FitResult } from "@/lib/fit-columns";
import { amountLocale, formatAmount, invoiceDecimals } from "@/lib/amount-format";
import { moneyDecimals } from "@/lib/money";
import { packFeatures } from "@/lib/tax/party-tax";
import { isGstLayout } from "@/lib/gst-layouts";
import { isGstSheetKind } from "@/lib/gst-sheet-model";
import { GstSheet, gstPageCount } from "@/components/print/gst/gst-sheet";
import { GstBlockedSheet } from "@/components/print/gst/gst-blocked";
import { EXTRA_COL_SOURCES, type ExtraColSource,
  asAccent,
  asLang,
  asLayout,
  layoutForBooks,
  drawnLayout,
  ownGeneralLook,
  asTextSize,
  borderCss,
  asTopMm,
  caption,
  currencyMarkUrl,
  effectiveInvoiceFields,
  invoiceTableCols,
  isNewCw,
  modernSheet,
  newcwVariant,
  totalsRowFlags,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the layout lock test pins this import
  INVOICE_COL_LABELS,
  parsePrintOpts,
  sizeToItemPt,
  sizeToTotalsPt,
  type InvoiceLang,
  type InvoiceLayout,
  type InvoicePrintOpts,
  type InvoiceTableCol,
  type PrintDoc,
  type PrintLine,
} from "@/lib/invoice-theme";
import { columnWidths, headerLabel, safeHex } from "@/lib/invoice-header";
import { SIGN_DEFAULT_PT, STAMP_DEFAULT_PT, clampMarkPt, clampOffsetPt, clampOffsetYPt, marksAreCustom } from "@/lib/mark-size";
import { bankDetailLines, bankDetailsBlockMm } from "@/lib/bank-lines";
import { modernFootMm, modernHeadMm, modernLineWeight } from "@/lib/modern-sheet";
import { formatRoundOff, normalizeRoundOffPolicy } from "@/lib/round-off";
import { reconcileSavedLineVat } from "@/lib/vat-allocate";
import { classicShowsHsnColumn, printLinesWithoutDuplicateHsn, sheetPrintOpts } from "@/lib/print-hsn-desc";
import { EXTRA_FIT_MAX_PCT, extraCellText, extraHeadLabels, extraHeadingEm, extraTextEm } from "@/lib/print-extra-fit";
import { DUE_DATE_ROW_MM, ON_RECEIPT_LABEL, printDueDisplay, printShowsDueDate, type PrintDueDisplay } from "@/lib/print-due-date";
import { CLASSIC_CALIB_MM, LETTERHEAD_SAVED_MM, SPARE_MM, newCwFootMm, totalsRowMm, newCwTotalsStart, paginatePrintItems, type PaginateCtx } from "@/lib/print-paginate";
import { extraParts } from "@/lib/extra-lines";
import { scopeInvoiceCss } from "@/lib/invoice-css";
import { settingsForKind } from "@/lib/doc-layouts";
import { generalPrintDoc, generalPrintSettings, generalTotalLabel, isGeneralBooks, printDocDate, printTaxIdLabel, printTaxName } from "@/lib/general-print";
import { footerLine, pageExtrasAttrs, pageExtrasBottomMm, pageExtrasFigureScale, pageExtrasFontFactor, pageExtrasSideMm, pageExtrasTopMm, parsePageExtras } from "@/lib/page-extras";
import type { Setting } from "@/lib/types";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { formatPcClock, usePcTimeZone } from "@/lib/pc-time";

const BOXED: InvoiceLayout[] = ["tally", "tally2", "boxed", "newcw", "newcw2", "newcw3", "newcw4"];

/** The layout a document prints with. A gst-* layout draws invoices, proformas, quotations and credit / debit notes; any other document (receipt, payment, purchase, delivery note) prints with the Standard layout. */
function layoutFor(kind: PrintKind, settings: Setting): InvoiceLayout {
  const layout = chosenLayout(settings);
  // Fix 641: a General layout is drawn by its base sheet (with its own look on top, see ownGeneralLook)
  return isGstLayout(layout) && !isGstSheetKind(kind) ? "tally" : drawnLayout(layout);
}

/** The layout the company chose, as allowed for its country. */
function chosenLayout(settings: Setting): InvoiceLayout {
  return layoutForBooks(asLayout(settings.invoice_design), packFeatures(String(settings.tax_regime || "")).partyState, String(settings.tax_regime || "").toUpperCase() === "GEN");
}

/** Fix 856: a quotation has tax lines in every country (and a General invoice can), so the tax lines alone do not make it GST. */
function gstHeading(col: string, customEn: string | undefined, settings: Setting, doc: PrintDoc): boolean {
  return (col === "vat" || col === "vatPct") && Boolean(doc.taxLines?.length) && !String(customEn || "").trim() && packFeatures(String(settings.tax_regime || "")).partyState;
}
/** Fix 641: a General company's tax columns are headed with its own tax name ("Sales tax 16%", "Sales tax %") unless it named them. */
function generalTaxHead(col: string, customEn: string | undefined, settings: Setting, doc: PrintDoc): { en: string; ar: string } | null {
  if (!isGeneralBooks(settings) || (col !== "vat" && col !== "vatPct") || String(customEn || "").trim()) return null;
  const name = printTaxName(settings);
  const en = col === "vatPct" ? `${name} %` : doc.taxHead ? doc.taxHead : `${name} ${vatPercentText(Number(doc.vatRatePct ?? 0))}`;
  return { en, ar: en };
}

function isTaxInvoice(kind: PrintKind) {
  return kind === "invoice";
}

const BOX_EDGE: CSSProperties = {
  border: "1px solid #0c1f2e",
  boxShadow: "inset 0 0 0 1px #0c1f2e",
};

export type PrintKind =
  | "invoice"
  | "proforma"
  | "credit-note"
  | "debit-note"
  | "receipt"
  | "payment"
  | "purchase-order"
  | "purchase"
  | "quotation"
  | "delivery-note";

// The print window may not know the open company's regime: the sheet sets the currency it prints in (India groups in lakh / crore).
let printAmountCurrency = "";
// Fix 115: decimals printed on the invoice (Settings: "Decimal places on invoices"; empty = the books' decimals, 2 when not known)
let printDecimals = 2;
// Fix 641: the tax name printed (VAT; a General company's own name). Set by the sheet like the currency above.
let printTax = "VAT";
function fmtAmt(n: number) {
  return Number(n || 0).toLocaleString(amountLocale(printAmountCurrency), {
    minimumFractionDigits: printDecimals,
    maximumFractionDigits: printDecimals,
  });
}

function Ar({ children, lang }: { children: ReactNode; lang: InvoiceLang }) {
  if (!children) return null;
  if (lang === "en") return null;
  return (
    <span className="invoice-ar" dir="rtl" lang="ar">
      {children}
    </span>
  );
}

/** Fix 233: extra text keeps its line breaks. */
function ExtraText({ lines }: { lines: string[] }) {
  return <>{lines.map((line, i) => <Fragment key={i}>{i ? <br /> : null}{line}</Fragment>)}</>;
}

/**
 * Fix 233: the item and its extra text. Extra typed after Ctrl+Enter (it starts with a new line) prints under the item without
 * brackets; otherwise it follows the item in brackets, as before.
 */
function LineDesc({ it, itemClass }: { it: PrintLine; itemClass?: string }) {
  const ex = extraParts(it.extraDesc);
  const name = itemClass ? <span className={itemClass}>{it.description}</span> : it.description;
  if (!ex.text) return <>{name}</>;
  if (ex.below) {
    return (
      <>
        {name}
        <br />
        <span className="line-extra-below"><ExtraText lines={ex.lines} /></span>
      </>
    );
  }
  return <>{name} (<ExtraText lines={ex.lines} />)</>;
}

function Bi({ lang, en, ar, stack }: { lang: InvoiceLang; en: string; ar: string; stack?: boolean }) {
  if (lang === "en" || en === ar) return <>{en}</>;
  if (lang === "ar") return <Ar lang={lang}>{ar}</Ar>;
  if (stack) {
    return (
      <span className="inv-bi inv-bi-stack" dir="ltr">
        <span className="inv-bi-en">{en}</span>
        <span className="inv-bi-ar" dir="rtl">{ar}</span>
      </span>
    );
  }
  return (
    <span className="inv-bi" dir="ltr">
      {en}
      <span className="inv-bi-slash"> / </span>
      <Ar lang={lang}>{ar}</Ar>
    </span>
  );
}


function DueDateValue({ lang, display }: { lang: InvoiceLang; display: PrintDueDisplay }) {
  if (display.kind === "on-receipt") {
    return (
      <span className="due-on-receipt">
        <Bi lang={lang} en={ON_RECEIPT_LABEL.en} ar={ON_RECEIPT_LABEL.ar} />
      </span>
    );
  }
  return (
    <b className="due-date-value" dir="ltr">
      {display.text}
    </b>
  );
}

function TwoToneName({ name }: { name: string }) {
  const parts = String(name || "").trim().split(/\s+/);
  if (parts.length < 2) return <>{name}</>;
  return (
    <>
      <span className="zoho-name-a">{parts[0]}</span> <span className="zoho-name-b">{parts.slice(1).join(" ")}</span>
    </>
  );
}

function signShift(x: number, y: number): CSSProperties {
  return {
    position: "relative",
    left: `${Number(x) || 0}mm`,
    top: `${-(Number(y) || 0)}mm`,
  };
}

function Ltr({ children }: { children: ReactNode }) {
  return (
    <span dir="ltr" className="inv-ltr">
      {children}
    </span>
  );
}

function Money({ n, mark, role = "total" }: { n: number; mark: string; role?: MoneyRole }) {
  const display = currencyDisplay();
  const shown = symbolVisible(role, display) ? mark : "";
  return (
    <span className="inv-money" dir="ltr">
      <CurrencyMark mark={shown} imageClass="inv-dh" textClass="inv-dh-text" scale={display.scalePct / 100} />
      <span className="inv-amt">{fmtAmt(n)}</span>
    </span>
  );
}

function VatName({ lang }: { lang: InvoiceLang }) {
  return <Bi lang={lang} en={printTax} ar="الضريبة" />;
}

function vatPercentText(percent: number) {
  const n = Math.round(Number(percent) * 100) / 100;
  if (!Number.isFinite(n)) return "5%";
  const text = Math.abs(n - Math.round(n)) < 0.001 ? String(Math.round(n)) : String(n);
  return `${text}%`;
}

function VatLabel({ lang, stacked = false, percent = 5 }: { lang: InvoiceLang; stacked?: boolean; percent?: number }) {
  const shown = vatPercentText(percent);
  if (stacked) {
    return (
      <span className="inv-vat-head">
        <VatName lang={lang} />
        <span className="inv-vat-rate" dir="ltr">
          {shown}
        </span>
      </span>
    );
  }
  return (
    <>
      <VatName lang={lang} /> {shown}
    </>
  );
}

/** Fix 58: Trade Bill To / Invoice Details height — 14 mm covers four lines; each extra line ≈ 5.1 mm. */
function newCwMetaMm(kind: PrintKind, doc: PrintDoc, opts: ReturnType<typeof parsePrintOpts>, voucher: boolean, settings?: Setting) {
  if (kind === "credit-note") {
    const customerLines = 1 + (doc.customerAddress ? 1 : 0) + (doc.customerPhone ? 1 : 0) + (doc.customerTrn ? 1 : 0)
      + (opts.showPlaceOfSupply === true && doc.placeOfSupplyName ? 1 : 0);
    const sourceLines = (doc.invoiceNo || doc.invoiceDate ? 2 : 0) + (doc.terms ? 2 : 0);
    return 14 + 5.1 * Math.max(0, customerLines + sourceLines - 4);
  }
  const right =
    2 +
    (printShowsDueDate(kind, opts, settings) ? 1 : 0) +
    (opts.showTime === true && doc.createdAt ? 1 : 0) +
    (kind === "delivery-note" && doc.invoiceNo ? 1 : 0) +
    (opts.showDoNo !== false && kind !== "delivery-note" && doc.doNo ? 1 : 0) +
    (opts.showPoNo !== false && doc.poNo ? 1 : 0);
  const left =
    1 +
    (doc.customerAddress ? 1 : 0) +
    (doc.customerPhone ? 1 : 0) +
    (doc.customerTrn ? 1 : 0) +
    (opts.showPlaceOfSupply === true && !voucher && String(doc.placeOfSupplyName || "").trim() ? 1 : 0);
  return 14 + 5.1 * Math.max(0, Math.max(right, left) - 4);
}


// Fix 311: the table's normal column widths, exactly as the layout prints them today (explicit widths, or the CSS widths scaled to
// 100% the way the browser scales a fixed table). Only used when "Widen number columns to fit big amounts" is on.
const CSS_COL_PCT: Record<string, number> = { sn: 5.5, partNo: 10, desc: 44, extra: 12, qty: 8.5, unit: 8, unitPrice: 15, amount: 15, vatPct: 8, vat: 12, totalAmount: 12 };

export function layoutBaseWidths(layout: InvoiceLayout, cols: InvoiceTableCol[], opts: InvoicePrintOpts, settings: Setting): Record<string, number> {
  const headerOn = settings.invoice_header_override === true;
  const hasCustomWidths = Boolean(opts.headerWidths && Object.keys(opts.headerWidths).length);
  if (isNewCw(layout) || headerOn || hasCustomWidths || layout === "zoho") {
    return columnWidths(cols, layout === "zoho" ? { qty: 12, ...opts.headerWidths } : opts.headerWidths) as Record<string, number>;
  }
  const raw = cols.map((c) => (c === "desc" && layout === "tally2" ? 40 : CSS_COL_PCT[c] ?? 12));
  const sum = raw.reduce((a, b) => a + b, 0) || 100;
  const out: Record<string, number> = {};
  cols.forEach((c, i) => {
    out[c] = Math.round(((raw[i] * 100) / sum) * 10) / 10;
  });
  return out;
}

/** Fix 311: new widths when the tick is on and a figure does not fit; null = print exactly as before. */
/** Fix 439: margins or own fonts are switched on (with them off the page plan stays exactly as before). */
function pageExtrasActiveFor(opts: ReturnType<typeof parsePrintOpts>): boolean {
  const px = parsePageExtras(opts.pageExtras);
  // Fix 440: the extra column also narrows Description
  return pageExtrasSideMm(px) > 0 || pageExtrasFontFactor(px) < 1 || opts.extraColOn === true;
}

/**
 * Fix 439: the page plan counts 72 letters per Description line at normal width. With side margins or a wider font that is too
 * many for some layouts, so the real width of the Description (millimetres) and the letter width of the font decide instead.
 */
function realDescFactor(kind: PrintKind, settings: Setting, fitted: FitResult | null, itemFontPt: number): number {
  const opts = sheetPrintOpts(kind, settings);
  const layout = layoutFor(kind, settings);
  const cols = invoiceTableCols(layout, opts, { voucher: false, hideQty: false, deliveryNote: kind === "delivery-note" });
  const widths: Partial<Record<string, number>> = fitted ? fitted.widths : layoutBaseWidths(layout, cols, opts, settings);
  const px = parsePageExtras(opts.pageExtras);
  const descMm = ((Number(widths.desc) || 40) / 100) * (TABLE_MM - pageExtrasSideMm(px)) - 3;
  const letterMm = Math.max(1, itemFontPt) * 0.3528 * 0.52 / pageExtrasFontFactor(px);
  return Math.max(0.2, Math.min(1, descMm / letterMm / 72));
}

export function fittedColumns(kind: PrintKind, settings: Setting, doc: PrintDoc): FitResult | null {
  const opts = sheetPrintOpts(kind, settings);
  if (kind === "receipt" || kind === "payment" || kind === "delivery-note") return null;
  const layout = layoutFor(kind, settings);
  const cols = invoiceTableCols(layout, opts, { voucher: false, hideQty: false, deliveryNote: false });
  if (!cols.includes("desc")) return null;
  const hasExtra = cols.includes("extra");
  const fitNumbers = Boolean(opts.fitNumbers);
  // Fix 485: the extra column still auto-fits when "Widen number columns" is off
  if (!fitNumbers && !hasExtra) return null;
  const size = asTextSize(settings.invoice_text_size);
  const fontPt = opts.itemFontPt || sizeToItemPt(size);
  const display = currencyDisplay();
  const markRaw = symbolVisible("detail", display) || symbolVisible("total", display) ? currencyMarkUrl(settings.currency_symbol, settings.currency) : "";
  const pm = parseMark(markRaw);
  const scale = display.scalePct / 100;
  const mark = pm.kind === "image" ? { imageEm: 1.04 * scale } : pm.kind === "text" ? { text: pm.text } : null;
  const need: Record<string, number> = {};
  const take = (col: string, em: number) => {
    if (em > (need[col] || 0)) need[col] = em;
  };
  const items = doc.items || [];
  let qtySum = 0;
  let amtSum = 0;
  let vatSum = 0;
  for (const it of items) {
    const q = Number(it.quantity || 0);
    qtySum += q;
    amtSum += Number(it.amount || 0);
    vatSum += Number(it.vatAmount || 0);
    if (fitNumbers) {
      take("qty", textEm(layout === "zoho" ? `${q.toFixed(2)} ${it.unit || "Pcs"}` : String(it.quantity ?? "")));
      take("unitPrice", moneyEm(fmtAmt(it.unitPrice), mark));
      take("amount", moneyEm(fmtAmt(it.amount), mark));
      take("vat", moneyEm(fmtAmt(it.vatAmount), mark));
      take("totalAmount", moneyEm(fmtAmt(Number(it.amount || 0) + Number(it.vatAmount || 0)), mark));
      if (it.vatRate != null && Number.isFinite(Number(it.vatRate))) take("vatPct", textEm(`${Math.round(Number(it.vatRate) * 100) / 100}%`));
    }
    // Fix 485: HS code / item code / Arabic name / remarks — same auto-fit as the figure columns
    if (hasExtra) take("extra", extraTextEm(extraCellText(it, opts.extraColSource)));
  }
  // the column-total row under the items is bold
  if (fitNumbers) {
    take("qty", textEm(String(Math.round(qtySum * 1000) / 1000), true));
    take("amount", moneyEm(fmtAmt(amtSum), mark, true));
    take("vat", moneyEm(fmtAmt(vatSum), mark, true));
    take("totalAmount", moneyEm(fmtAmt(amtSum + vatSum), mark, true));
  }
  // empty remarks: still size the column to its heading
  if (hasExtra && !(need.extra > 0)) need.extra = 0.01;
  const visible: Record<string, number> = {};
  // Fix 439: figures in a wider font need wider columns (the extra column is text, not a figure)
  const figScale = pageExtrasFigureScale(parsePageExtras(opts.pageExtras));
  for (const c of cols) {
    if (!need[c]) continue;
    visible[c] = c === "extra" ? need[c] : need[c] * figScale;
  }
  // Corporate's number cells have 2 mm padding (styles.css), the others the table's 5px.
  const padMm = layout === "zoho" ? 2 : undefined;
  // Fix 313: each number column = its biggest figure + the space (it may shrink), never narrower than its heading line.
  const headEm: Record<string, number> = {};
  const lang = asLang(settings.invoice_lang);
  const stackHeads = settings.invoice_header_override === true && lang === "both";
  for (const c of Object.keys(visible)) {
    if (c === "extra") {
      const l = extraHeadLabels(opts);
      headEm[c] = extraHeadingEm(l.en, l.ar, lang, stackHeads);
      continue;
    }
    const custom = opts.headerLabels?.[c as keyof typeof opts.headerLabels];
    const gstHead = gstHeading(c, custom?.en, settings, doc);
    const gen = generalTaxHead(c, custom?.en, settings, doc);
    const l = gstHead ? { en: "GST %", ar: "GST %" } : gen || headerLabel(c as Parameters<typeof headerLabel>[0], opts.headerLabels);
    headEm[c] = headingEm(l.en, l.ar);
    // CE Fix 23: the tax name of a General company can be long and its table heading stays on one line (own heading style): the column is made
    // wide enough for it, at the size the heading prints, up to a fifth of the table
    if (gen && settings.invoice_header_override === true) {
      const headPt = Math.min(16, Math.max(6, Math.round(Number(settings.invoice_header_pt) || 10)));
      headEm[c] = Math.min((headEm[c] * headPt * 1.04) / fontPt, usedEmForPct(20, { fontPt, gapPt: opts.numberGapPt, padMm }));
      visible[c] = Math.max(visible[c], headEm[c]);
    }
  }
  // Fix 439: side margins make the table narrower; the number columns keep the millimetres their figures need
  const tableMm = TABLE_MM - pageExtrasSideMm(parsePageExtras(opts.pageExtras));
  const widths = layoutBaseWidths(layout, cols, opts, settings);
  if (visible.extra) {
    // Headings print about 1 pt smaller than the item font; measure them at that size
    // and keep the same 1.06 safety as number cells so "HS Code /" stays on one line.
    const headPt = Math.max(7, fontPt - 1);
    headEm.extra = (headEm.extra || 0) * (headPt / fontPt) * 1.06;
    // A heading already wraps inside the layout width, so it must not force the column to grow.
    // Cell data may still grow the column, up to EXTRA_FIT_MAX_PCT, and then wraps.
    const headCap = usedEmForPct(widths.extra, { fontPt, tableMm, gapPt: opts.numberGapPt, padMm });
    if (headCap > 0) headEm.extra = Math.min(headEm.extra, headCap);
    visible.extra = capNeedEm(visible.extra, { fontPt, tableMm, gapPt: opts.numberGapPt, padMm, headEm: headEm.extra, maxPct: EXTRA_FIT_MAX_PCT });
  }
  const fit = fitColumnWidths({ cols, widths, needEm: visible, fontPt, gapPt: opts.numberGapPt, padMm, headEm, tableMm });
  return fit.changed ? fit : null;
}

export function printSheetCtx(kind: PrintKind, settings: Setting, doc: PrintDoc): PaginateCtx & {
  itemFontPt: number;
  totalsFontPt: number;
  boxed: boolean;
  hideMoney: boolean;
  voucher: boolean;
  halfPage: boolean;
  /** Fix 58: Trade — index of the column where the totals block starts. */
  newcwFootStart?: number;
} {
  printAmountCurrency = String(settings.currency || "");
  printDecimals = invoiceDecimals(settings.invoice_decimals, moneyDecimals());
  printTax = printTaxName(settings);
  const layout = layoutFor(kind, settings);
  const modern = modernSheet(chosenLayout(settings));
  const size = asTextSize(settings.invoice_text_size);
  const opts = sheetPrintOpts(kind, settings);
  const boxed = BOXED.includes(layout);
  const newcw = isNewCw(layout);
  const hideMoney = kind === "delivery-note";
  const voucher = kind === "receipt" || kind === "payment";
  // Fix 116: a receipt / payment voucher has one money column, so it keeps the Trade foot whatever Trade layout is chosen
  const cwv = voucher ? 1 : newcwVariant(layout);
  const halfPage = kind === "receipt" || kind === "payment";
  const itemFontPt = opts.itemFontPt || sizeToItemPt(size);
  const totalsFontPt = opts.totalsFontPt || sizeToTotalsPt(size);
  const fields = effectiveInvoiceFields(layout, opts);
  const flags = totalsRowFlags(layout, fields.subtotal, Boolean(settings.sales_discount_enable), doc.discount);
  const bankCount = bankDetailLines(settings.bank_details).length;
  const roundAmount = Number(doc.roundOffAmount || 0);
  const roundPolicy = normalizeRoundOffPolicy(settings.round_off_policy || "");
  const showRound = !hideMoney && !voucher && (Math.abs(roundAmount) > 0.005 || (roundPolicy.showZero && doc.roundOffAmount != null));
  const extraTotalsRows = showRound && (Math.abs(roundAmount) > 0.005 || roundPolicy.showRow || roundPolicy.showZero)
    ? (Math.abs(roundAmount) > 0.005 && roundPolicy.showBefore ? 2 : 1)
    : 0;
  const fitted = fittedColumns(kind, settings, doc);
  // Fix 58: Trade totals start under NET, or further left when the labels / amounts need more room.
  const cwFoot = newcw
    ? (() => {
        const cols = invoiceTableCols(layout, opts, { voucher, hideQty: halfPage, deliveryNote: kind === "delivery-note" });
        const roundPolicy = normalizeRoundOffPolicy(settings.round_off_policy || "");
        // Fix 59b: measure the label exactly as it prints (English / Arabic, in the chosen language).
        const printLang = asLang(settings.invoice_lang);
        const lab = (en: string, ar: string) => (printLang === "en" ? en : printLang === "ar" ? ar : `${en} / ${ar}`);
        const labels = [
          flags.subtotal ? lab("Subtotal", "المجموع") : "",
          flags.discount ? lab("Discount", "الخصم") : "",
          fields.taxable ? lab("Taxable", "الخاضع للضريبة") : "",
          ...(fields.vatTotal ? (doc.taxLines?.length ? doc.taxLines.map((t) => t.label) : [lab(`${printTaxName(settings)} 5%`, "الضريبة 5%")]) : []),
          extraTotalsRows === 2 ? lab(roundPolicy.beforeLabel, roundPolicy.beforeLabelAr) : "",
          extraTotalsRows ? lab(roundPolicy.label || "Round Off", roundPolicy.labelAr || "التقريب") : "",
          lab(generalTotalLabel(settings), "الإجمالي"),
        ].filter(Boolean);
        const big = Math.max(Math.abs(Number(doc.subtotal) || 0), Math.abs(Number(doc.totalAmount) || 0));
        const markChars = markTextLength(currencyMarkUrl(settings.currency_symbol, settings.currency));
        const amountText = big.toLocaleString("en-US", { minimumFractionDigits: printDecimals, maximumFractionDigits: printDecimals }) + "0".repeat(markChars);
        return newCwTotalsStart({ cols, widths: fitted ? fitted.widths : columnWidths(cols, opts.headerWidths), labels, amountText, totalsFontPt });
      })()
    : null;
  return {
    itemFontPt,
    totalsFontPt,
    halfPage,
    boxed,
    showLogo: Boolean(opts.logo && settings.logo_url),
    showBank: Boolean(opts.notes && bankCount) && !hideMoney,
    showTerms: Boolean(opts.terms) && !hideMoney,
    showWords: Boolean(fields.words),
    repeatHeader: Boolean(opts.repeatHeader),
    voucher,
    hideMoney,
    // Fix 439: the extra top / bottom margin and the footer line come off the item space of every page
    topMm: asTopMm(settings.invoice_top_mm) + pageExtrasTopMm(parsePageExtras(opts.pageExtras)) + pageExtrasBottomMm(parsePageExtras(opts.pageExtras)),
    expandTable:
      (modern ? opts.expandModern === true : Boolean(opts.expandTable)) &&
      (kind === "invoice" ||
        kind === "purchase" ||
        kind === "proforma" ||
        kind === "quotation" ||
        kind === "credit-note" ||
        kind === "delivery-note") &&
      !halfPage,
    // Fix 311: a narrower Description wraps sooner, so the page plan counts the extra lines
    // Fix 439: a narrower table (side margins) and a wider font both mean more wrapped lines
    descFactor: pageExtrasActiveFor(opts)
      ? Math.min(
          (fitted ? fitted.descFactor : 1) * ((TABLE_MM - pageExtrasSideMm(parsePageExtras(opts.pageExtras))) / TABLE_MM) * pageExtrasFontFactor(parsePageExtras(opts.pageExtras)),
          realDescFactor(kind, settings, fitted, itemFontPt),
        )
      : fitted
        ? fitted.descFactor
        : 1,
    showColTotal: kind === "delivery-note" || (newcw && !voucher && !hideMoney),
    // Fix 104: per-layout multi-page options
    totalsRows:
      (flags.subtotal ? 1 : 0) +
      (flags.discount ? 1 : 0) +
      (fields.taxable ? 1 : 0) +
      (fields.vatTotal ? (doc.taxLines?.length || 1) : 0) +
      extraTotalsRows +
      1,
    sigOnCont: opts.sigLastOnly === false,
    calibMm: CLASSIC_CALIB_MM[layout] || 0,
    spare: halfPage || voucher ? undefined : SPARE_MM[layout],
    letterheadSavedMm: (() => { const x = parsePageExtras(opts.pageExtras); return x.margins && x.letterhead ? LETTERHEAD_SAVED_MM[layout] || 0 : 0; })(),
    maxRows: opts.maxRows || 0,
    minLastRows: opts.minLastRows || 3,
    carryForward: opts.carryForward === true,
    bankBlockMm: boxed && !newcw && Boolean(opts.notes && bankCount) && !hideMoney ? bankDetailsBlockMm(bankCount) : 0,
    // Formal stacks the letterhead and the title in one centred column, so its header is about 22 mm taller than the budget assumes (Fix 90).
    metaExtraMm: (newcw ? newCwMetaMm(kind, doc, opts, voucher, settings) : (boxed && (kind === "invoice" || kind === "quotation" || kind === "proforma") ? 7.5 : 0) + (layout === "formal" ? 22 : 0) + (kind === "credit-note" ? Math.max(boxed ? 7.5 : 0, newCwMetaMm(kind, doc, opts, voucher, settings) - 14) : 0)) + (!newcw && layout !== "zoho" && printShowsDueDate(kind, opts, settings) ? DUE_DATE_ROW_MM : 0),
    extraTotalsRows,
    ...(modern && !voucher
      ? modernPlan(kind, settings, doc, modern, {
          itemFontPt,
          totalsFontPt,
          hideMoney,
          totalsRows: (flags.subtotal ? 1 : 0) + (flags.discount ? 1 : 0) + (fields.taxable ? 1 : 0) + (fields.vatTotal ? (doc.taxLines?.length || 1) : 0) + extraTotalsRows + 1,
          bankLines: opts.notes ? bankCount : 0,
        })
      : {}),
    ...(layout === "zoho" && !hideMoney && !voucher
      ? {
          // Fix 104: Corporate's last page = totals band (the left column of words, terms and bank decides its height) + signatures + legal line, measured on the drawn sheet
          footMm: (() => {
            const totalsRows = (fields.subtotal ? 1 : 0) + (settings.sales_discount_enable ? 1 : 0) + (fields.taxable ? 1 : 0) + (fields.vatTotal ? (doc.taxLines?.length || 1) : 0) + extraTotalsRows + 1;
            const left = (fields.words ? 14 : 0) + (opts.terms ? 8 : 0) + (opts.notes && bankCount ? 6.5 + bankCount * 3.9 : 0) + 4;
            const band = Math.max(totalsRows * 7.7, left);
            const sign = opts.signCustomer || opts.signCompany || opts.received || opts.delivered ? 41 : 0;
            return { last: Math.round((16 + band + sign + 9 + 3 - 8) * 10) / 10, cont: Math.round((totalsRowMm(totalsFontPt) + (opts.sigLastOnly === false ? 44 : 0)) * 10) / 10 };
          })(),
        }
      : {}),
    ...(newcw
      ? {
          inlineExtra: true,
          // Trade fills the page down to the signature box unless "Expand item table" is switched off for this layout (Fix 90).
          expandTable:
            Boolean(opts.expandTable) &&
            (kind === "invoice" ||
              kind === "purchase" ||
              kind === "proforma" ||
              kind === "quotation" ||
              kind === "credit-note" ||
              kind === "delivery-note") &&
            !halfPage,
          // Trade: words + payment terms sit beside the totals; bank has its own box (last page only).
          showWords: false,
          showTerms: false,
          footMm: newCwFootMm({
            itemFontPt,
            totalsFontPt,
            variant: cwv,
            totalsRows:
              (flags.subtotal ? 1 : 0) +
              (flags.discount ? 1 : 0) +
              (fields.taxable ? 1 : 0) +
              (fields.vatTotal ? (doc.taxLines?.length || 1) : 0) +
              extraTotalsRows +
              1,
            wordsChars: !voucher && !hideMoney && fields.words ? spellNumber(doc.totalAmount, knownCurrency(settings.currency)).length : 0,
            termsChars: !voucher && !hideMoney && opts.terms ? String(doc.terms || "AS AGREED").length + 1 : 0,
            bankLines: !voucher && !hideMoney && opts.notes ? bankCount : 0,
            leftWidthMm: cwFoot?.leftWidthMm,
            sigOnCont: opts.sigLastOnly === false,
          }),
          newcwFootStart: cwFoot?.start,
        }
      : {}),
  };
}

function TaxInvoiceRefs({
  lang,
  doc,
  showDo,
  showPo,
  due,
}: {
  lang: InvoiceLang;
  doc: PrintDoc;
  showDo: boolean;
  showPo: boolean;
  due?: PrintDueDisplay | null;
}) {
  // Fix 58: cells flow two per row; a hidden D/O No or PO No closes up (no empty slot).
  // Place of Supply prints under the customer (Bill To), not here.
  // Fix 484: Due Date sits directly under Date (column 2). Invoice No spans those two rows so the grid has no hole.
  const top: { key: string; en: string; ar: string; value: string; ltr: boolean }[] = [
    { key: "no", en: "Invoice No", ar: "رقم الفاتورة", value: doc.no, ltr: true },
    { key: "date", en: "Date", ar: "التاريخ", value: printDocDate(doc, doc.date), ltr: true },
  ];
  const rest: { key: string; en: string; ar: string; value: string; ltr: boolean }[] = [];
  if (showDo) rest.push({ key: "do", en: "D/O No", ar: "إذن التسليم", value: doc.doNo || "—", ltr: true });
  if (showPo) rest.push({ key: "po", en: "PO No", ar: "رقم أمر الشراء", value: doc.poNo || "—", ltr: true });
  rest.push({ key: "cust", en: "Customer ID", ar: "رمز العميل", value: doc.customerCode || "—", ltr: true });
  const dueOn = Boolean(due);
  const restStart = dueOn ? 3 : 2;
  const lastRow = rest.length ? restStart + Math.floor((rest.length - 1) / 2) : dueOn ? 2 : 1;
  const cellCls = (col: number, row: number, hasRight: boolean) =>
    ["ref-cell", hasRight ? "ref-split" : "", row === lastRow ? "ref-last" : ""].filter(Boolean).join(" ");
  const cell = (item: (typeof top)[number], col: number, row: number, hasRight: boolean, rowSpan = 1) => (
    <div key={item.key} className={cellCls(col, row, hasRight)} style={{ gridColumn: col, gridRow: rowSpan > 1 ? `${row} / span ${rowSpan}` : row }}>
      <dt>
        <Bi lang={lang} en={item.en} ar={item.ar} />
      </dt>
      <dd dir={item.ltr ? "ltr" : undefined}>{item.value}</dd>
    </div>
  );
  return (
    <dl className="invoice-refs invoice-refs-slots">
      {cell(top[0], 1, 1, true, dueOn ? 2 : 1)}
      {cell(top[1], 2, 1, false)}
      {dueOn && due ? (
        <div key="due" className={cellCls(2, 2, false)} style={{ gridColumn: 2, gridRow: 2 }}>
          <dt>
            <Bi lang={lang} en="Due Date" ar="تاريخ الاستحقاق" />
          </dt>
          <dd dir={due.kind === "date" ? "ltr" : undefined}>
            <DueDateValue lang={lang} display={due} />
          </dd>
        </div>
      ) : null}
      {rest.map((item, index) => {
        const col = (index % 2) + 1;
        const row = restStart + Math.floor(index / 2);
        const hasRight = col === 1 && index + 1 < rest.length;
        return cell(item, col, row, hasRight);
      })}
    </dl>
  );
}

/** The document's printed title. */
function sheetTitle(kind: PrintKind, settings: Setting): { en: string; ar: string } {
  const titles: Record<PrintKind, { en: string; ar: string }> = {
    invoice: { en: settings.invoice_title_en || "TAX INVOICE", ar: settings.invoice_title_ar || "فاتورة ضريبية" },
    proforma: { en: "PROFORMA INVOICE", ar: "فاتورة عرض سعر" },
    "credit-note": {
      en: String(settings.tax_regime || "").toUpperCase() === "AE" ? "TAX CREDIT NOTE" : "CREDIT NOTE",
      ar: String(settings.tax_regime || "").toUpperCase() === "AE" ? "إشعار دائن ضريبي" : "إشعار دائن",
    },
    "debit-note": { en: "DEBIT NOTE", ar: "إشعار مدين" },
    receipt: { en: "RECEIPT", ar: "سند قبض" },
    payment: { en: "PAYMENT VOUCHER", ar: "سند صرف" },
    "purchase-order": { en: "PURCHASE ORDER", ar: "أمر شراء" },
    purchase: { en: "PURCHASE BILL", ar: "فاتورة مشتريات" },
    quotation: { en: "QUOTATION", ar: "عرض سعر" },
    "delivery-note": { en: "DELIVERY NOTE", ar: "إذن تسليم" },
  };
  return titles[kind];
}

/** Fix 940: the real heights of a modern sheet for this document, so the page plan never puts more on a page than fits. */
function modernPlan(kind: PrintKind, settings: Setting, doc: PrintDoc, sheet: "lines" | "number", c: { itemFontPt: number; totalsFontPt: number; hideMoney: boolean; totalsRows: number; bankLines: number }) {
  const opts = sheetPrintOpts(kind, settings);
  const lang = asLang(settings.invoice_lang), en = lang === "en", size = asTextSize(settings.invoice_text_size);
  const label = (e: string, a: string) => (en ? e : lang === "ar" ? a : `${e} / ${a}`);
  const widthMm = TABLE_MM - pageExtrasSideMm(parsePageExtras(opts.pageExtras));
  const taxId = printTaxIdLabel(settings) ?? packFeatures(String(settings.tax_regime || "")).taxIdLabel;
  const taxText = (no: unknown) => (no ? `${label(taxId, "الرقم الضريبي")}: ${no}` : "");
  const contacts = [
    opts.address ? String(settings.address || "") : "",
    opts.phone && settings.phone ? `${label("Tel", "هاتف")}: ${settings.phone}` : "",
    opts.email ? String(settings.email || "") : "",
    opts.trn ? taxText(settings.vat_trn) : "",
  ].filter((x) => x.trim());
  const credit = kind === "credit-note";
  const place = String(doc.placeOfSupplyName || "").trim();
  const showDo = opts.showDoNo !== false, showPo = opts.showPoNo !== false;
  const amounts = credit && (doc.invoiceSupplyValue != null || Number(doc.invoiceTotal) > 0);
  const refs = [doc.no, printDocDate(doc, doc.date)];
  if (credit) refs.push(...(amounts ? [formatAmount(doc.totalAmount), formatAmount(doc.totalAmount), formatAmount(doc.totalAmount)] : []));
  else {
    if (kind === "invoice" && printShowsDueDate(kind, opts, settings)) refs.push("00/00/0000");
    if (kind !== "delivery-note" && showDo) refs.push(doc.doNo || "—");
    if (kind === "delivery-note" || isTaxInvoice(kind)) { if (showPo) refs.push(doc.poNo || "—"); }
    if (kind === "delivery-note") refs.push(doc.invoiceNo || "—");
    else if (kind === "invoice") refs.push(doc.customerCode || "—");
    else if (!isTaxInvoice(kind)) refs.push(doc.terms || "AS AGREED");
  }
  const stampPt = clampMarkPt(settings.stamp_size_pt, STAMP_DEFAULT_PT), signPt = clampMarkPt(settings.signature_size_pt, SIGN_DEFAULT_PT);
  const headerOn = settings.invoice_header_override === true;
  const common = { sheet, lang, size, widthMm, contacts };
  return {
    metaExtraMm: 0,
    calibMm: 0,
    spare: undefined,
    // the PAID stamp stays inside the item table: a paid invoice gets room for it under the last item
    ...(opts.expandModern !== true && kind === "invoice" && doc.receivedInFull === true && paidStampShown(opts, settings)
      ? { expandTable: true, fillOnlyMm: paidRoomMm(opts.paidStamp || PAID_DEFAULTS, Boolean(doc.paidOn || doc.date), !en) }
      : {}),
    headMm: modernHeadMm({
      ...common,
      companySize: asTextSize(settings.invoice_company_size),
      titleSize: asTextSize(settings.invoice_title_size),
      logo: Boolean(opts.logo && settings.logo_url),
      company: opts.companyName ? String(settings.company_name || "") : "",
      companyAr: opts.companyName ? String(settings.company_name_ar || "") : "",
      title: lang === "ar" ? sheetTitle(kind, settings).ar : sheetTitle(kind, settings).en,
      customer: `${kind !== "invoice" && doc.customerCode ? `${doc.customerCode} · ` : ""}${doc.customerName || ""}`,
      customerMeta: [doc.customerAddress || "", doc.customerPhone || "", taxText(doc.customerTrn), place && (credit || opts.showPlaceOfSupply === true) ? `${label("Place of Supply", "مكان التوريد")}: ${place}` : ""].filter((x) => String(x).trim()),
      correctionRows: credit ? (doc.invoiceNo || doc.invoiceDate ? 2 : 1) : 0,
      reason: credit ? String(doc.terms || "—") : "",
      refs,
      wideRefs: amounts ? 1 : 0,
      totalTop: sheet === "lines" && !c.hideMoney && opts.showTotalTop !== false,
      headerFontPt: headerOn ? Math.min(16, Math.max(6, Math.round(Number(settings.invoice_header_pt) || 10))) : Math.max(7, c.itemFontPt - 1),
      headerPadPx: headerOn ? Math.min(15, Math.max(2, Math.round(Number(settings.invoice_header_pad) || 4))) : null,
    }),
    footMm: modernFootMm({
      ...common,
      ...c,
      words: effectiveInvoiceFields(layoutFor(kind, settings), opts).words ? spellNumber(doc.totalAmount, knownCurrency(settings.currency)) : "",
      terms: opts.terms && !credit ? String(doc.terms || "AS AGREED") : "",
      signBoxes: [opts.received, opts.delivered, opts.signCustomer, opts.signCompany].filter(Boolean).length,
      signMm: marksAreCustom(stampPt, signPt) ? Math.max(33, (Math.max(stampPt, signPt, (20 * 72) / 25.4) * 25.4) / 72 + 16) : 33,
      sigOnCont: opts.sigLastOnly === false,
      colTotal: kind === "delivery-note",
    }),
  };
}

/** Fix 940: the items of a modern sheet with the number of lines each one really prints (used by the page plan only). */
function modernItems<T extends PrintLine>(kind: PrintKind, settings: Setting, doc: PrintDoc, items: T[], itemFontPt: number): T[] {
  if (!modernSheet(chosenLayout(settings))) return items;
  const opts = sheetPrintOpts(kind, settings), layout = layoutFor(kind, settings);
  const cols = invoiceTableCols(layout, opts, { voucher: false, hideQty: false, deliveryNote: kind === "delivery-note" });
  const widths: Partial<Record<string, number>> = fittedColumns(kind, settings, doc)?.widths || layoutBaseWidths(layout, cols, opts, settings);
  const px = parsePageExtras(opts.pageExtras);
  const descMm = (((Number(widths.desc) || 40) / 100) * (TABLE_MM - pageExtrasSideMm(px)) - 3) * pageExtrasFontFactor(px);
  return items.map((it) => {
    const ex = extraParts(it.extraDesc);
    return { ...it, lineWeight: modernLineWeight(it, ex.below, ex.text ? ex.lines : [], descMm, itemFontPt) };
  });
}

/** Fix 940: the size of a large figure on the modern sheets: `pt` at most, smaller when the text would not fit `widthMm`. */
function modernFigurePt(text: string, pt: number, widthMm: number) {
  return Math.round(Math.max(9, Math.min(pt, widthMm / (Math.max(1, text.length) * 0.205))) * 10) / 10;
}

function docNoLabel(kind: PrintKind): { en: string; ar: string } {
  if (kind === "proforma") return { en: "Proforma No.", ar: "رقم العرض" };
  if (kind === "quotation") return { en: "Quotation No.", ar: "رقم عرض السعر" };
  if (kind === "credit-note") return { en: "Credit Note No.", ar: "رقم الإشعار" };
  if (kind === "debit-note") return { en: "Debit Note No.", ar: "رقم الإشعار" };
  if (kind === "receipt") return { en: "Receipt No.", ar: "رقم السند" };
  if (kind === "payment") return { en: "Payment No.", ar: "رقم الصرف" };
  if (kind === "delivery-note") return { en: "D/O No.", ar: "إذن التسليم" };
  if (kind === "purchase-order") return { en: "PO No.", ar: "رقم أمر الشراء" };
  if (kind === "purchase") return { en: "Bill No.", ar: "رقم الفاتورة" };
  return { en: "Invoice No.", ar: "رقم الفاتورة" };
}

/** Trade "Invoice Details" box. Uses only existing document fields; Time only when Show Time is on. */
function CreditNoteDetails({ lang, doc, time }: { lang: InvoiceLang; doc: PrintDoc; time: string }) {
  const original = Number(doc.invoiceSupplyValue ?? doc.invoiceTotal ?? 0);
  const difference = Number(doc.supplyDifference ?? doc.totalAmount ?? 0);
  return <dl className="invoice-refs credit-note-refs">
    <div><dt><Bi lang={lang} en="Credit Note No" ar="رقم الإشعار" /></dt><dd dir="ltr">{doc.no}</dd></div>
    <div><dt><Bi lang={lang} en="Date" ar="التاريخ" /></dt><dd dir="ltr">{printDocDate(doc, doc.date)}</dd></div>
    {time ? <div className="credit-note-wide"><dt><Bi lang={lang} en="Time" ar="الوقت" /></dt><dd dir="ltr">{time}</dd></div> : null}
    {doc.invoiceSupplyValue != null || Number(doc.invoiceTotal) > 0 ? <>
      <div><dt><Bi lang={lang} en="Original value" ar="القيمة الأصلية" /></dt><dd dir="ltr">{formatAmount(original)}</dd></div>
      <div><dt><Bi lang={lang} en="Corrected value" ar="القيمة المصححة" /></dt><dd dir="ltr">{formatAmount(original - difference)}</dd></div>
      <div className="credit-note-wide"><dt><Bi lang={lang} en="Difference" ar="الفرق" /></dt><dd dir="ltr">{formatAmount(difference)}</dd></div>
    </> : null}
  </dl>;
}

function NewCwDetails({
  lang,
  kind,
  doc,
  time,
  showDo,
  showPo,
  due,
}: {
  lang: InvoiceLang;
  kind: PrintKind;
  doc: PrintDoc;
  time: string;
  showDo: boolean;
  showPo: boolean;
  due?: PrintDueDisplay | null;
}) {
  const noLabel = docNoLabel(kind);
  const rows: { key: string; en: string; ar: string; value: string; due?: PrintDueDisplay }[] = [
    { key: "no", en: noLabel.en, ar: noLabel.ar, value: doc.no },
    { key: "date", en: "Date", ar: "التاريخ", value: printDocDate(doc, doc.date) },
  ];
  if (due) rows.push({ key: "due", en: "Due Date", ar: "تاريخ الاستحقاق", value: "", due });
  if (time) rows.push({ key: "time", en: "Time", ar: "الوقت", value: time });
  if (kind === "credit-note") {
    if (doc.invoiceNo) rows.push({ key: "inv", en: "Original invoice", ar: "الفاتورة الأصلية", value: doc.invoiceNo });
    if (doc.invoiceDate) rows.push({ key: "invdate", en: "Invoice date", ar: "تاريخ الفاتورة", value: printDocDate(doc, doc.invoiceDate) });
    if (Number(doc.invoiceTotal) > 0) {
      const original = Number(doc.invoiceSupplyValue ?? doc.invoiceTotal);
      const difference = Number(doc.supplyDifference ?? doc.totalAmount ?? 0);
      rows.push({ key: "origval", en: "Original value", ar: "القيمة الأصلية", value: formatAmount(original) });
      rows.push({ key: "corrval", en: "Corrected value", ar: "القيمة المصححة", value: formatAmount(original - difference) });
      rows.push({ key: "diff", en: "Difference", ar: "الفرق", value: formatAmount(difference) });
    }
    if (doc.terms) rows.push({ key: "reason", en: "Reason", ar: "السبب", value: doc.terms });
  }
  if (showDo && kind !== "delivery-note" && doc.doNo) rows.push({ key: "do", en: "D/O No.", ar: "إذن التسليم", value: doc.doNo });
  if (showPo && doc.poNo) rows.push({ key: "po", en: "PO No.", ar: "رقم أمر الشراء", value: doc.poNo });
  return (
    <div className="newcw-details">
      <div className="invoice-kicker">
        <Bi lang={lang} en="Invoice Details:" ar="تفاصيل الفاتورة:" />
      </div>
      <dl className="newcw-rows">
        {rows.map((row) => (
          <div key={row.key} className="newcw-row">
            <dt>
              <Bi lang={lang} en={row.en} ar={row.ar} />:
            </dt>
            <dd dir={row.due && row.due.kind !== "date" ? undefined : "ltr"}>
              {row.due ? <DueDateValue lang={lang} display={row.due} /> : row.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function planPrintPages(kind: PrintKind, companySettings: Setting, rawDoc: PrintDoc) {
  // Fix 441: a document type may print with its own design (switch in Invoice Design)
  const settings = generalPrintSettings(settingsForKind(kind, companySettings, packFeatures(String(companySettings.tax_regime || "")).partyState), rawDoc);
  const doc = generalPrintDoc(settings, rawDoc);
  if (kind === "receipt" || kind === "payment") return planVoucherPages(settings, doc, kind);
  if (doc.integrityIssues?.length) return [{ items: [], fillMm: 0, isLast: true, showFullHeader: true }];
  if (kind === "quotation" && doc.quotation?.layoutMode === "professional") return quotationPages(quotationExportModel(settings, doc)).map((_, i, pages) => ({ items: [], fillMm: 0, isLast: i === pages.length - 1, showFullHeader: true }));
  const gst = layoutFor(kind, settings);
  if (isGstLayout(gst) && isGstSheetKind(kind)) {
    return Array.from({ length: gstPageCount(kind, gst, settings, doc) }, () => ({ items: [], fillMm: 0, isLast: false, showFullHeader: true }));
  }
  const planOpts = sheetPrintOpts(kind, settings);
  const planItems = printLinesWithoutDuplicateHsn(
    doc.items,
    classicShowsHsnColumn(kind, planOpts, { voucher: false, deliveryNote: kind === "delivery-note" }, settings),
    settings,
  );
  const ctx = printSheetCtx(kind, settings, doc);
  return paginatePrintItems(modernItems(kind, settings, doc, planItems, ctx.itemFontPt), ctx);
}

/** One sheet per page. An India GST layout is drawn by its own component (own file); every other layout by the sheet below. */
export function PrintSheet(rawProps: { kind: PrintKind; settings: Setting; doc: PrintDoc; onPageCount?: (count: number) => void }) {
  // Fix 441: a document type may print with its own design (switch in Invoice Design); off = the company's settings as before
  const printSettings = generalPrintSettings(settingsForKind(rawProps.kind, rawProps.settings, packFeatures(String(rawProps.settings.tax_regime || "")).partyState), rawProps.doc);
  const props = { ...rawProps, settings: printSettings, doc: generalPrintDoc(printSettings, rawProps.doc) };
  if (props.kind === "receipt" || props.kind === "payment") return <VoucherPrintSheet kind={props.kind} settings={props.settings} doc={props.doc} />;
  if (props.doc.integrityIssues?.length) return <GstBlockedSheet doc={props.doc} />;
  if (props.kind === "quotation" && props.doc.quotation?.layoutMode === "professional") return <QuotationProfessionalPrint settings={props.settings} doc={props.doc} onPageCount={props.onPageCount} />;
  const layout = layoutFor(props.kind, props.settings);
  if (isGstLayout(layout) && isGstSheetKind(props.kind)) return <GstSheet kind={props.kind} layout={layout} settings={props.settings} doc={props.doc} />;
  return <ClassicPrintSheet {...props} />;
}

function ClassicPrintSheet({
  kind,
  settings,
  doc,
}: {
  kind: PrintKind;
  settings: Setting;
  doc: PrintDoc;
}) {
  printAmountCurrency = String(settings.currency || "");
  printDecimals = invoiceDecimals(settings.invoice_decimals, moneyDecimals());
  printTax = printTaxName(settings);
  const layout = layoutFor(kind, settings);
  const chosen = chosenLayout(settings);
  const modern = modernSheet(chosen);
  const generalLook = ownGeneralLook(chosen) ? ` gen-look ${chosen}` : "";
  const size = asTextSize(settings.invoice_text_size);
  const companySize = asTextSize(settings.invoice_company_size);
  const titleSize = asTextSize(settings.invoice_title_size);
  const accent = asAccent(settings.invoice_accent);
  const lang = asLang(settings.invoice_lang);
  const topMm = asTopMm(settings.invoice_top_mm);
  const opts = sheetPrintOpts(kind, settings);
  const px = parsePageExtras(opts.pageExtras);
  const pxAttrs = pageExtrasAttrs(px);
  const ctx = printSheetCtx(kind, settings, doc);
  const { itemFontPt, totalsFontPt, boxed, hideMoney, voucher, halfPage } = ctx;
  const newcw = isNewCw(layout);
  const cwv = voucher ? 1 : newcwVariant(layout);
  const pcZone = usePcTimeZone();
  const docTime = newcw && opts.showTime === true ? formatPcClock(doc.createdAt, pcZone) : "";
  const website = newcw && opts.showWebsite === true ? String(settings.website || "").trim() : "";
  // Fix 58: PO No can be hidden (default shown); Place of Supply prints under the customer on every layout.
  const showPo = opts.showPoNo !== false;
  const showDue = printShowsDueDate(kind, opts, settings);
  const due = showDue ? printDueDisplay(doc.date, doc.dueDate) : null;
  const placeName = String(doc.placeOfSupplyName || "").trim();
  const placeCode = String(doc.placeOfSupplyCode || "").trim();
  const indiaOpenCredit = kind === "credit-note"
    && String(settings.tax_regime || "").toUpperCase() === "IN"
    && !String(doc.customerTrn || "").trim()
    && Boolean(placeName);
  const placeShown = indiaOpenCredit
    ? (placeCode ? `${placeName} (${placeCode})` : placeName)
    : (opts.showPlaceOfSupply === true && !voucher ? placeName : "");
  const titleEn = sheetTitle(kind, settings).en;
  const titleAr = sheetTitle(kind, settings).ar;
  const taxable = Number(doc.subtotal) - Number(doc.discount || 0);
  const mark = currencyMarkUrl(settings.currency_symbol, settings.currency);
  const taxIdLabel = printTaxIdLabel(settings) ?? packFeatures(String(settings.tax_regime || "")).taxIdLabel;
  const taxIdLabelAr = taxIdLabel === "TRN" ? "الرقم الضريبي" : taxIdLabel;
  const wordsCurrency = knownCurrency(settings.currency);
  const showLogo = ctx.showLogo;
  const hideQty = halfPage;
  const colList = invoiceTableCols(layout, opts, { voucher, hideQty, deliveryNote: kind === "delivery-note" });
  const colCount = colList.length;
  // Fix 311: "Widen number columns to fit big amounts" (null = exactly the layout's own widths)
  const fittedAll = fittedColumns(kind, settings, doc);
  const fitted = fittedAll && colList.every((c) => typeof fittedAll.widths[c] === "number") ? fittedAll : null;
  // The chosen space between figure and column line = the number cells' own padding (empty = the layout's padding).
  const fitGap = opts.fitNumbers !== false && opts.numberGapPt != null && kind !== "receipt" && kind !== "payment" && kind !== "delivery-note" ? (fittedAll ? fittedAll.gapPt : opts.numberGapPt) : null;
  const bankParsed = bankDetailLines(settings.bank_details);
  const showBank = ctx.showBank;
  // Trade zeroes showTerms in the pagination ctx (terms live in its last-page box), so read the option here.
  const showTerms = kind !== "credit-note" && (newcw ? Boolean(opts.terms) && !hideMoney : ctx.showTerms);
  const showStamp = settings.show_stamp_on_pdf !== false && Boolean(settings.stamp_url);
  const stampPt = clampMarkPt(settings.stamp_size_pt, STAMP_DEFAULT_PT);
  const signPt = clampMarkPt(settings.signature_size_pt, SIGN_DEFAULT_PT);
  const stampOff = clampOffsetPt(settings.stamp_offset_pt);
  const signOff = clampOffsetPt(settings.signature_offset_pt);
  const stampOffY = clampOffsetYPt(settings.stamp_offset_y_pt);
  const signOffY = clampOffsetYPt(settings.signature_offset_y_pt);
  const marksCustom = marksAreCustom(stampPt, signPt);
  const marksNudged = stampOff !== 0 || signOff !== 0 || stampOffY !== 0 || signOffY !== 0;
  const fields = effectiveInvoiceFields(layout, opts);
  const flags = totalsRowFlags(layout, fields.subtotal, Boolean(settings.sales_discount_enable), doc.discount);
  const allItems = printLinesWithoutDuplicateHsn((doc.items || []).map((it, index, list) => {
    const shown = reconcileSavedLineVat({
      lines: list.map((line) => ({
        amount: Number(line.amount || 0),
        vatAmount: Number(line.vatAmount || 0),
        rate: line.vatRate == null || !Number.isFinite(Number(line.vatRate)) ? null : Number(line.vatRate) / 100,
      })),
      discount: Number(doc.discount || 0),
      headerVat: Number(doc.vatAmount || 0),
    });
    return { ...it, vatAmount: shown[index] ?? Number(it.vatAmount || 0) };
  }), classicShowsHsnColumn(kind, opts, { voucher, deliveryNote: kind === "delivery-note" }, settings), settings);
  const sumQty = allItems.reduce((s, it) => s + Number(it.quantity || 0), 0);
  const sumAmt = allItems.reduce((s, it) => s + Number(it.amount || 0), 0);
  const sumVat = allItems.reduce((s, it) => s + Number(it.vatAmount || 0), 0);
  const sumLineTotal = sumAmt + sumVat;
  const showColTotal =
    kind === "delivery-note" ||
    (newcw && !voucher && !hideMoney) ||
    ((layout === "tally" || layout === "tally2") && Boolean(settings.show_tally2_total_row) && !voucher && !hideMoney);

  const brandMeta: string[] = [];
  if (opts.address && settings.address) brandMeta.push(settings.address);

  const pages = paginatePrintItems(modernItems(kind, settings, doc, allItems, itemFontPt), ctx);
  const pageCount = pages.length;
  const doExpand = ctx.expandTable;
  const leadKeys: InvoiceTableCol[] = ["sn", "partNo", "desc", "extra"];
  const leadCols = hideQty ? 0 : colList.filter((c) => leadKeys.includes(c)).length;
  // Fix 57: Trade totals start under NET (first money column); words + payment terms fill the columns before it.
  const cwMoneyAt = colList.findIndex((c) => c === "amount" || c === "vatPct" || c === "vat" || c === "totalAmount");
  const footLead = newcw && !hideMoney ? (ctx.newcwFootStart != null && ctx.newcwFootStart >= 1 ? ctx.newcwFootStart : cwMoneyAt >= 1 ? cwMoneyAt : leadCols) : leadCols;
  const footRight = Math.max(1, colCount - footLead);

  // Fix 61: the layout's custom style, checked and scoped to this layout's sheet (nothing is drawn if it fails the check).
  const customStyle = scopeInvoiceCss(settings.invoice_custom_css, layout);

  return (
    <>
      {customStyle.ok && customStyle.css ? <style data-invoice-custom-style="">{customStyle.css}</style> : null}
      {pages.map((page, pageIndex) => {
        const isLast = page.isLast;
        const pageItems = page.items;
        const startNo = pages.slice(0, pageIndex).reduce((n, p) => n + p.items.length, 0);
        const showFullHeader = page.showFullHeader;
        // Fix 104: running total carried forward (net + tax of the rows so far), shown only when the layout's option is on
        const gross = (list: typeof allItems) => list.reduce((s, it) => s + Number(it.amount || 0) + Number(it.vatAmount || 0), 0);
        const broughtIn = opts.carryForward === true && pageIndex > 0 ? gross(allItems.slice(0, startNo)) : 0;
        const carriedOut = opts.carryForward === true && !isLast ? gross(allItems.slice(0, startNo + pageItems.length)) : 0;
        // Fix 104: signature boxes / stamp on pages before the last only when the layout's options say so
        const showSigs = isLast || opts.sigLastOnly === false;
        const showMarks = isLast || opts.stampLastOnly === false;
        const letterheadInTable = false;
        const totalTop = modern === "lines" && !hideMoney && opts.showTotalTop !== false;
        const showLetterhead = showFullHeader;
        const fillMm = doExpand ? page.fillMm : 0;
        const footRows: {
          key: string;
          grand?: boolean;
          continued?: boolean;
          labelEn?: string;
          labelAr?: string;
          amount?: number;
          labelNode?: ReactNode;
          amountText?: string;
        }[] = [];
        if (!isLast) {
          footRows.push({ key: "cont", grand: true, continued: true });
        } else if (!hideMoney) {
          if (voucher) {
            if (doc.discount > 0) {
              footRows.push({ key: "disc", labelEn: "Discount", labelAr: "الخصم", amount: doc.discount });
            }
            footRows.push({ key: "total", labelEn: generalTotalLabel(settings), labelAr: "الإجمالي", amount: doc.totalAmount, grand: true });
          } else {
            const showDisc = flags.discount;
            if (flags.subtotal) {
              footRows.push({ key: "sub", labelEn: layout === "zoho" ? "SubTotal" : "Subtotal", labelAr: "المجموع", amount: doc.subtotal });
            }
            if (showDisc) footRows.push({ key: "disc", labelEn: "Discount", labelAr: "الخصم", amount: doc.discount || 0 });
            if (fields.taxable) {
              footRows.push({ key: "tax", labelEn: "Taxable", labelAr: "الخاضع للضريبة", amount: taxable });
            }
            if (fields.vatTotal && doc.taxLines?.length) {
              for (const [taxIndex, t] of doc.taxLines.entries()) {
                footRows.push({ key: `gst${taxIndex}`, labelEn: t.label, labelAr: t.label, amount: t.amount });
              }
            } else if (fields.vatTotal) {
              const vatText = vatPercentText(doc.vatRatePct ?? 5);
              footRows.push({
                key: "vat",
                labelEn: `${printTax} ${vatText}`,
                labelAr: vatText === "5%" ? "الضريبة 5%" : `الضريبة ${vatText}`,
                amount: doc.vatAmount,
                labelNode: <VatLabel lang={lang} percent={doc.vatRatePct ?? 5} />,
              });
            }
            const roundPolicy = normalizeRoundOffPolicy(settings.round_off_policy || "");
            const roundAmount = Number(doc.roundOffAmount || 0);
            const showRound = Math.abs(roundAmount) > 0.005 || (roundPolicy.showZero && doc.roundOffAmount != null);
            if (showRound && (Math.abs(roundAmount) > 0.005 || roundPolicy.showRow || roundPolicy.showZero)) {
              const before = doc.totalBeforeRoundOff == null ? Number(doc.totalAmount || 0) - roundAmount : Number(doc.totalBeforeRoundOff);
              if (Math.abs(roundAmount) > 0.005 && roundPolicy.showBefore) {
                footRows.push({ key: "before", labelEn: roundPolicy.beforeLabel, labelAr: roundPolicy.beforeLabelAr, amount: before });
              }
              footRows.push({
                key: "round",
                labelEn: roundPolicy.label || "Round Off",
                labelAr: roundPolicy.labelAr || "التقريب",
                amount: roundAmount,
                amountText: formatRoundOff(roundAmount, roundPolicy.negativeStyle),
              });
            }
            footRows.push({ key: "total", labelEn: generalTotalLabel(settings), labelAr: "الإجمالي", amount: doc.totalAmount, grand: true });
          }
        }
        // Fix 104: Corporate (UAE) last page: words, payment terms and bank details stand in one column beside the totals,
        // with an independent compact totals stack so long bank details cannot stretch the totals rows.
        // Fix 104: Trade and Corporate end a page before the last with a full-width bordered "Continued" row
        const boxedCont = newcw || layout === "zoho";
        const zohoBand = layout === "zoho" && isLast && !hideMoney && !voucher && footRows.length > 0 && footLead > 0;
        const headerOn = settings.invoice_header_override === true;
        const headerPt = Math.min(16, Math.max(6, Math.round(Number(settings.invoice_header_pt) || 10)));
        const headerPad = Math.min(15, Math.max(2, Math.round(Number(settings.invoice_header_pad) || 4)));
        const headerBg = safeHex(settings.invoice_table_header_color, accent);
        const headerInk = safeHex(settings.invoice_table_header_text, headerOn ? "#000000" : "#f4fffe");
        const hasCustomWidths = Boolean(opts.headerWidths && Object.keys(opts.headerWidths).length);
        // Fix 59b: Trade always uses explicit column widths, so the totals start is computed on the real columns.
        const widths = fitted ? fitted.widths : newcw || headerOn || hasCustomWidths || layout === "zoho" ? columnWidths(colList, layout === "zoho" ? { qty: 12, ...opts.headerWidths } : opts.headerWidths) : null;
        const embedBank = Boolean(isLast && showBank && !voucher && !hideMoney && leadCols > 0 && footRows.length && layout !== "zoho" && !newcw);
        const slotPt = (20 * 72) / 25.4;
        const baselinePt = Math.max(stampPt, signPt, slotPt);
        const markExtraMm = marksCustom ? Math.max(0, (baselinePt * 25.4) / 72 - 20) : 0;
        const adjustedFill = doExpand ? Math.max(0, fillMm - markExtraMm) : 0;
        const baselineLabel: CSSProperties | undefined = marksCustom ? { marginBottom: `${baselinePt}pt` } : undefined;
        const baselineBox: CSSProperties | undefined = marksCustom ? { minHeight: `calc(${baselinePt}pt + 16mm)` } : undefined;
        const baselineSpace: CSSProperties | undefined = marksCustom
          ? {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: `${baselinePt}pt`,
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "center",
              gap: "6px",
            }
          : undefined;
        const markImage = (heightPt: number, x: number, y: number): CSSProperties | undefined => {
          const shift = x || y ? { transform: `translate(${x}pt, ${-y}pt)` } : {};
          return marksCustom
            ? {
                height: `${heightPt}pt`,
                width: "auto",
                maxWidth: "none",
                background: "transparent",
                alignSelf: "flex-end",
                marginBottom: 0,
                objectFit: "contain",
                objectPosition: "center bottom",
                ...shift,
              }
            : x || y
              ? { ...shift, background: "transparent" }
              : undefined;
        };
        // Address, phone, e-mail and tax number: under the company name, or at the foot of the page (Modern Number)
        const hasContacts = Boolean(brandMeta.length || (opts.phone && settings.phone) || (opts.email && settings.email) || (opts.trn && settings.vat_trn));
        const contactLines = (
            <>
              {brandMeta.map((line) => (
                <div key={line} className={newcw ? "invoice-brand-meta newcw-addr" : "invoice-brand-meta"}>
                  {line}
                </div>
              ))}
              {opts.phone && settings.phone ? (
                <div className="invoice-brand-meta">
                  <Bi lang={lang} en={newcw ? "Phone" : "Tel"} ar="هاتف" />
                  {": "}
                  <Ltr>{settings.phone}</Ltr>
                </div>
              ) : null}
              {opts.email && settings.email ? (
                <div className="invoice-brand-meta">
                  {newcw ? (
                    <>
                      <Bi lang={lang} en="Email" ar="البريد" />
                      {": "}
                    </>
                  ) : null}
                  <Ltr>{settings.email}</Ltr>
                </div>
              ) : null}
              {opts.trn && settings.vat_trn && (
                <div className="invoice-trn">
                  {caption(lang, taxIdLabel, taxIdLabelAr)}: <Ltr>{settings.vat_trn}</Ltr>
                </div>
              )}
            </>
        );
        return (
          <article
            key={`p-${pageIndex}`}
            className={`invoice-a4 invoice-page layout-${layout}${modern ? ` modern-sheet modern-${modern}` : ""}${newcw && layout !== "newcw" ? " layout-newcw" : ""}${newcw ? ` cw-v${cwv} layout-boxed` : ""} size-${size} co-${companySize} ti-${titleSize} lang-${lang}${halfPage ? " invoice-half" : ""}${doExpand ? " expand-table" : ""}${marksCustom ? " marks-sized" : ""}${marksNudged ? " marks-nudged" : ""}${pxAttrs.className}${generalLook}`}
            data-print-ready={doc.no ? "1" : "0"}
            data-page={`${pageIndex + 1}-${pageCount}`}
            data-page-count={pageCount}
            dir="ltr"
            lang="en"
            style={
              {
                "--inv-accent": accent,
                "--inv-line": borderCss(opts.borderMm),
                "--inv-top-extra": `${topMm + pageExtrasTopMm(px)}mm`,
                ...pxAttrs.style,
                "--inv-th-color": headerOn ? headerBg : settings.invoice_table_header_color || (newcw ? "#eef0f3" : accent),
                "--inv-th-text": newcw && !headerOn && !settings.invoice_table_header_color ? "#1f2937" : headerInk,
                "--inv-fs-table": `${itemFontPt}pt`,
                "--inv-fs-th": headerOn ? `${headerPt}pt` : `${Math.max(7, itemFontPt - 1)}pt`,
                "--inv-th-pad": headerOn ? `${headerPad}px` : "4px 6px",
                "--inv-fs-grand": `${totalsFontPt}pt`,
                "--inv-fs-words": `${totalsFontPt}pt`,
                "--inv-fill-h": adjustedFill > 0 ? `${adjustedFill}mm` : "0mm",
              } as CSSProperties
            }
          >
            {pageCount > 1 && showFullHeader ? (
              <div className="invoice-sheet-page" dir="ltr">
                {pageIndex + 1} / {pageCount}
              </div>
            ) : null}
            {!showFullHeader && pageCount > 1 ? (
              <div className="invoice-cont-head">
                <span dir="ltr">{doc.no}</span>
                <span dir="ltr">{printDocDate(doc, doc.date)}</span>
                <span dir="ltr">
                  {pageIndex + 1} / {pageCount}
                </span>
              </div>
            ) : null}

            {opts.original && kind === "invoice" && !letterheadInTable ? (
              <div className="invoice-copy-mark" dir="ltr">
                ORIGINAL
              </div>
            ) : null}

            {boxed && showFullHeader ? (
              <div className="invoice-doc-title">
                {lang !== "ar" && <div className="invoice-title-en">{titleEn}</div>}
                {lang !== "en" && (
                  <div className="invoice-title-ar invoice-ar" dir="rtl" lang="ar">
                    {titleAr}
                  </div>
                )}
              </div>
            ) : null}

            {!letterheadInTable && showLetterhead ? (
              <>
                <header className="invoice-head">
                  <div className="invoice-brand">
                    {showLogo && (
                      <img src={settings.logo_url || ""} alt="" className="invoice-logo" width={96} height={96} />
                    )}
                    <div className="min-w-0">
                      {opts.companyName && (
                        <div className="invoice-company">
                          {layout === "zoho" ? <TwoToneName name={settings.company_name} /> : settings.company_name}
                        </div>
                      )}
                      {opts.companyName && lang !== "en" && settings.company_name_ar ? (
                        <div className="invoice-company-ar invoice-ar" dir="rtl" lang="ar">
                          {settings.company_name_ar}
                        </div>
                      ) : null}
                      {modern === "number" ? null : contactLines}
                      {website ? (
                        <div className="invoice-brand-meta newcw-web">
                          <Bi lang={lang} en="Web" ar="الموقع" />
                          {": "}
                          <Ltr>{website}</Ltr>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {!boxed && (
                    <div className="invoice-title-block">
                      {lang !== "ar" && <div className="invoice-title-en">{titleEn}</div>}
                      {lang !== "en" && (
                        <div className="invoice-title-ar invoice-ar" dir="rtl" lang="ar">
                          {titleAr}
                        </div>
                      )}
                      {layout === "zoho" ? (
                        <div className="zoho-inv-no" dir="ltr">
                          {kind === "delivery-note" ? (
                            <>
                              Delivery Note: <strong>{doc.no}</strong>
                            </>
                          ) : (
                            <>
                              Invoice: <strong>{doc.no}</strong>
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </header>

                {modern === "number" ? (
                  <div className="modern-no">
                    <div className="invoice-kicker">
                      <Bi lang={lang} en={docNoLabel(kind).en.replace(/\.$/, "")} ar={docNoLabel(kind).ar} />
                    </div>
                    <div className="modern-big" dir="ltr" style={{ fontSize: `${modernFigurePt(doc.no, 27, 180)}pt` }}>{doc.no}</div>
                  </div>
                ) : null}
                <section className={`invoice-meta${kind === "credit-note" ? " credit-note-meta" : ""}${totalTop ? " with-total" : ""}`}>
                  <div className="invoice-bill">
                    <div className="invoice-kicker">
                      {kind === "purchase-order" || kind === "payment" ? (
                        <Bi lang={lang} en="Vendor" ar="المورد" />
                      ) : layout === "zoho" ? (
                        <Bi lang={lang} en="Customer :" ar="العميل :" />
                      ) : newcw ? (
                        <Bi lang={lang} en="Bill To:" ar="المشتري:" />
                      ) : (
                        <Bi lang={lang} en="Bill To" ar="المشتري" />
                      )}
                    </div>
                    <div className="invoice-bill-name">
                      {layout !== "zoho" && kind !== "invoice" && doc.customerCode ? `${doc.customerCode} · ` : ""}
                      {doc.customerName}
                    </div>
                    {doc.customerAddress && <div className="invoice-bill-meta">{doc.customerAddress}</div>}
                    {doc.customerPhone && (
                      <div className="invoice-bill-meta">
                        {newcw ? (
                          <>
                            <Bi lang={lang} en="Contact No" ar="رقم الاتصال" />
                            {": "}
                          </>
                        ) : null}
                        <Ltr>{doc.customerPhone}</Ltr>
                      </div>
                    )}
                    {doc.customerTrn && (
                      <div className="invoice-bill-meta">
                        {caption(lang, taxIdLabel, taxIdLabelAr)}: <Ltr>{doc.customerTrn}</Ltr>
                      </div>
                    )}
                    {placeShown ? (
                      <div className="invoice-bill-meta invoice-bill-place">
                        <Bi lang={lang} en="Place of Supply" ar="مكان التوريد" />
                        {": "}
                        <b>{placeShown}</b>
                      </div>
                    ) : null}
                    {kind === "credit-note" ? <dl className="credit-note-correction">
                      {doc.invoiceNo ? <div><dt><Bi lang={lang} en="Original invoice" ar="الفاتورة الأصلية" /></dt><dd dir="ltr">{doc.invoiceNo}</dd></div> : null}
                      {doc.invoiceDate ? <div><dt><Bi lang={lang} en="Invoice date" ar="تاريخ الفاتورة" /></dt><dd dir="ltr">{printDocDate(doc, doc.invoiceDate)}</dd></div> : null}
                      <div className="credit-note-wide"><dt><Bi lang={lang} en="Reason" ar="السبب" /></dt><dd>{doc.terms || "—"}</dd></div>
                    </dl> : null}
                  </div>
                  {kind === "credit-note" ? <CreditNoteDetails lang={lang} doc={doc} time={docTime} /> : newcw ? (
                    <NewCwDetails
                      lang={lang}
                      kind={kind}
                      doc={doc}
                      time={docTime}
                      showDo={opts.showDoNo !== false}
                      showPo={showPo}
                      due={due}
                    />
                  ) : layout === "zoho" ? (
                    <dl className="invoice-refs zoho-meta">
                      {kind === "delivery-note" ? (
                        <>
                          <div>
                            <dt>
                              <Bi lang={lang} en="Date" ar="التاريخ" />
                            </dt>
                            <dd className="zoho-date-value" dir="ltr">{printDocDate(doc, doc.date)}</dd>
                          </div>
                          <div>
                            <dt>
                              <Bi lang={lang} en="Invoice Number" ar="رقم الفاتورة" />
                            </dt>
                            <dd dir="ltr">{doc.invoiceNo || "—"}</dd>
                          </div>
                          {String(doc.poNo || "").trim() ? <div>
                            <dt>
                              <Bi lang={lang} en="Source" ar="المصدر" />
                            </dt>
                            <dd dir="ltr">{doc.poNo}</dd>
                          </div> : null}
                          <div>
                            <dt>
                              <Bi lang={lang} en="Customer Code" ar="رمز العميل" />
                            </dt>
                            <dd dir="ltr">{doc.customerCode || "—"}</dd>
                          </div>
                        </>
                      ) : (
                        <>
                      <div>
                        <dt>
                          <Bi lang={lang} en="Invoice Date" ar="تاريخ الفاتورة" />
                        </dt>
                        <dd className="zoho-date-value" dir="ltr">{printDocDate(doc, doc.date)}</dd>
                      </div>
                      {due ? (
                      <div>
                        <dt>
                          <Bi lang={lang} en="Due Date" ar="تاريخ الاستحقاق" />
                        </dt>
                        <dd className="zoho-date-value" dir={due.kind === "date" ? "ltr" : undefined}>
                          <DueDateValue lang={lang} display={due} />
                        </dd>
                      </div>
                      ) : null}
                      {String((showPo ? doc.poNo : "") || (opts.showDoNo !== false ? doc.doNo : "") || "").trim() ? <div>
                        <dt>
                          <Bi lang={lang} en="Source" ar="المصدر" />
                        </dt>
                        <dd dir="ltr">{(showPo ? doc.poNo : "") || (opts.showDoNo !== false ? doc.doNo : "")}</dd>
                      </div> : null}
                      <div>
                        <dt>
                          <Bi lang={lang} en="Customer Code" ar="رمز العميل" />
                        </dt>
                        <dd dir="ltr">{doc.customerCode || "—"}</dd>
                      </div>
                        </>
                      )}
                    </dl>
                  ) : kind === "invoice" ? (
                    <TaxInvoiceRefs
                      lang={lang}
                      doc={doc}
                      showDo={opts.showDoNo !== false}
                      showPo={showPo}
                      due={due}
                    />
                  ) : (
                  <dl className="invoice-refs">
                    <div>
                      <dt>
                        {isTaxInvoice(kind) ? (
                          <Bi lang={lang} en="Invoice No" ar="رقم الفاتورة" />
                        ) : kind === "proforma" ? (
                          <Bi lang={lang} en="Proforma No" ar="رقم العرض" />
                        ) : kind === "quotation" ? (
                          <Bi lang={lang} en="Quotation No" ar="رقم عرض السعر" />
                        ) : kind === "receipt" ? (
                          <Bi lang={lang} en="Receipt No" ar="رقم السند" />
                        ) : kind === "payment" ? (
                          <Bi lang={lang} en="Payment No" ar="رقم الصرف" />
                        ) : kind === "delivery-note" ? (
                          <Bi lang={lang} en="D/O No" ar="إذن التسليم" />
                        ) : (
                          <Bi lang={lang} en="PO No" ar="رقم أمر الشراء" />
                        )}
                      </dt>
                      <dd dir="ltr">{doc.no}</dd>
                    </div>
                    <div>
                      <dt>
                        <Bi lang={lang} en="Date" ar="التاريخ" />
                      </dt>
                      <dd dir="ltr">{printDocDate(doc, doc.date)}</dd>
                    </div>
                    {!voucher && kind !== "delivery-note" && opts.showDoNo !== false ? (
                      <div>
                        <dt>
                          <Bi lang={lang} en="D/O No" ar="إذن التسليم" />
                        </dt>
                        <dd dir="ltr">{doc.doNo || "—"}</dd>
                      </div>
                    ) : null}
                    {kind === "delivery-note" ? (
                      <>
                        {showPo ? (
                          <div>
                            <dt>
                              <Bi lang={lang} en="PO No" ar="رقم أمر الشراء" />
                            </dt>
                            <dd dir="ltr">{doc.poNo || "—"}</dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>
                            <Bi lang={lang} en="Invoice Number" ar="رقم الفاتورة" />
                          </dt>
                          <dd dir="ltr">{doc.invoiceNo || "—"}</dd>
                        </div>
                      </>
                    ) : isTaxInvoice(kind) ? (
                      showPo ? (
                        <div>
                          <dt>
                            <Bi lang={lang} en="PO No" ar="رقم أمر الشراء" />
                          </dt>
                          <dd dir="ltr">{doc.poNo || "—"}</dd>
                        </div>
                      ) : null
                    ) : (
                      <div>
                        <dt>
                          <Bi lang={lang} en="Payment terms" ar="شروط الدفع" />
                        </dt>
                        <dd>{doc.terms || "AS AGREED"}</dd>
                      </div>
                    )}
                  </dl>
                  )}
                  {totalTop ? (
                    <div className="modern-total">
                      <div className="invoice-kicker">
                        <Bi lang={lang} en={generalTotalLabel(settings)} ar="الإجمالي" />
                      </div>
                      <div className="modern-big" style={{ fontSize: `${modernFigurePt(`${fmtAmt(doc.totalAmount)}00`, 19, 46)}pt` }}>
                        <Money n={doc.totalAmount} mark={mark} />
                      </div>
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}

            <div className="invoice-a4-grow">
              <table className={`invoice-a4-table${voucher ? " voucher-table" : ""}${headerOn ? " header-override" : ""}${fitGap != null ? " fit-gap" : ""}`} style={fitGap != null ? ({ "--fit-gap": `${fitGap}pt` } as CSSProperties) : undefined}>
                <colgroup>
                  {colList.map((c) => (
                    <col key={c} className={tableColClass(c)} style={widths?.[c] ? { width: `${widths[c]}%` } : undefined} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {colList.map((c) => {
                      const custom = opts.headerLabels?.[c];
                      // India GST: the tax columns are headed GST unless the company chose its own heading (Fix 856: only in India).
                      const gstHead = gstHeading(c, custom?.en, settings, doc);
                      // Fix 440: the extra column is headed by what it shows unless the company named it
                      const extraHead = c === "extra" ? EXTRA_COL_SOURCES.find((x) => x.id === (opts.extraColSource || "blank")) : undefined;
                      const genHead = generalTaxHead(c, custom?.en, settings, doc);
                      const labels = gstHead
                        ? { en: c === "vat" ? "GST" : "GST %", ar: c === "vat" ? "GST" : "GST %" }
                        : genHead
                          ? genHead
                          : extraHead
                          ? { en: String(custom?.en || "").trim() || extraHead.en, ar: String(custom?.ar || "").trim() || extraHead.ar }
                          : headerLabel(c, opts.headerLabels);
                      const snPlain = c === "sn" && !headerOn && !String(custom?.en || "").trim() && !String(custom?.ar || "").trim();
                      return (
                        <th
                          key={c}
                          data-received-description={c === "desc" ? "1" : undefined}
                          className={c === "desc" || c === "partNo" || c === "extra" ? "text-start" : c === "sn" ? undefined : c === "vat" ? "th-vat th-num" : "th-num"}
                          style={layout === "zoho" && c === "desc" ? { textAlign: "start" } : headerOn ? { textAlign: lang === "ar" ? "right" : lang === "en" ? "left" : "center" } : undefined}
                        >
                          {snPlain ? "#" : tableColHeader(c, lang, labels, headerOn && lang === "both")}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {opts.carryForward === true && broughtIn > 0 ? (
                    <tr className="invoice-bf">
                      <td colSpan={colCount}>
                        <span><Bi lang={lang} en="Brought forward" ar="المنقول" /></span>
                        <b dir="ltr"><Money n={broughtIn} mark={mark} /></b>
                      </td>
                    </tr>
                  ) : null}
                  {pageItems.map((it, i) => (
                    <tr key={`${startNo}-${i}`}>
                      {colList.map((c) => (
                        <td key={c} className={c === "desc" ? "desc" : c === "extra" ? "extra-cell" : c === "sn" ? "num sn-cell" : "num"} dir={c === "desc" ? undefined : "ltr"}>
                          {tableColCell(c, it, startNo + i + 1, layout, mark, opts.extraColSource)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {doExpand && adjustedFill > 0 ? (
                    <tr className="invoice-a4-fill" aria-hidden="true">
                      {colList.map((c) => (
                        <td key={c}>
                          <div className="invoice-table-fill" style={{ height: `${adjustedFill}mm`, minHeight: `${adjustedFill}mm` }} />
                        </td>
                      ))}
                    </tr>
                  ) : null}
                  {showColTotal && isLast ? (
                    <tr className="invoice-col-total">
                      {colList.map((c) => (
                        <td key={c} className={c === "desc" ? "desc" : c === "sn" ? "num sn-cell" : "num"} dir={c === "desc" ? undefined : "ltr"}>
                          {c === "desc" && kind === "delivery-note" ? <Bi lang={lang} en="Total" ar="الإجمالي" /> : null}
                          {c === "desc" && newcw && kind !== "delivery-note" ? <Bi lang={lang} en="Total" ar="الإجمالي" /> : null}
                          {c === "qty" ? (layout === "zoho" ? Number(sumQty).toFixed(2) : sumQty) : null}
                          {c === "amount" && !hideMoney ? <Money n={sumAmt} mark={mark} /> : null}
                          {c === "vat" && !hideMoney ? <Money n={sumVat} mark={mark} /> : null}
                          {c === "totalAmount" && !hideMoney ? <Money n={sumLineTotal} mark={mark} /> : null}
                        </td>
                      ))}
                    </tr>
                  ) : null}
                </tbody>
                <tfoot>
                  {newcw && cwv === 3 && isLast && footLead > 0 && fields.words ? (
                    <tr className="invoice-foot-row newcw-words-row">
                      <td colSpan={colCount} className="foot-lead-cell newcw-foot-left newcw-foot-words">
                        <div className="newcw-foot-k">
                          <Bi lang={lang} en="Invoice Amount in Words:" ar="المبلغ كتابة:" />
                        </div>
                        <div className="newcw-foot-v">{spellNumber(doc.totalAmount, wordsCurrency)}</div>
                      </td>
                    </tr>
                  ) : null}
                  {zohoBand ? <tr className="zoho-footer-gap" aria-hidden="true"><td colSpan={colCount}><div /></td></tr> : null}
                  {footRows.map((row, i) => zohoBand && i > 0 ? null : (
                    <tr
                      key={row.key}
                      className={`${row.grand ? "invoice-foot-grand" : "invoice-foot-row"}${row.continued ? " invoice-continued" : ""}`}
                    >
                      {newcw && isLast && footLead > 0 ? (
                        (() => {
                          // Fix 57b: words beside Subtotal (all rows but Total), payment terms beside Total —
                          // so the line between them continues the line between Subtotal and Total.
                          const n = footRows.length;
                          const split = fields.words && showTerms && n >= 2;
                          const wordsBlock = fields.words ? (
                            <>
                              <div className="newcw-foot-k">
                                <Bi lang={lang} en="Invoice Amount in Words:" ar="المبلغ كتابة:" />
                              </div>
                              <div className="newcw-foot-v">{spellNumber(doc.totalAmount, wordsCurrency)}</div>
                            </>
                          ) : null;
                          const termsBlock = showTerms ? (
                            <>
                              <div className="newcw-foot-k">
                                <Bi lang={lang} en="Payment Terms:" ar="شروط الدفع:" />
                              </div>
                              <div className="newcw-foot-v">{doc.terms || "AS AGREED"}</div>
                            </>
                          ) : null;
                          if (cwv >= 2) {
                            // Fix 116: Trade Compact / Split — the amount in words stands beside every totals row; terms and bank are drawn below the totals.
                            // Trade Detail — the words have their own full-width row above; the left column holds the terms and the bank details.
                            if (i !== 0) return null;
                            return (
                              <td rowSpan={n} colSpan={footLead} className={`foot-lead-cell newcw-foot-left${cwv === 3 ? " newcw-foot-stack" : " newcw-foot-words"}`}>
                                {cwv === 3 ? (
                                  <>
                                    {termsBlock}
                                    {showBank && bankParsed.length ? (
                                      <>
                                        <div className="newcw-foot-k">
                                          <Bi lang={lang} en="Bank Account Details:" ar="تفاصيل الحساب البنكي:" />
                                        </div>
                                        <div className="newcw-foot-v newcw-foot-bank">
                                          {bankParsed.map((line, index) => (
                                            <div key={`${index}-${line.raw}`} dir="ltr">
                                              {line.raw}
                                            </div>
                                          ))}
                                        </div>
                                      </>
                                    ) : null}
                                  </>
                                ) : (
                                  wordsBlock
                                )}
                              </td>
                            );
                          }
                          if (split) {
                            if (i === 0) {
                              return (
                                <td rowSpan={n - 1} colSpan={footLead} className="foot-lead-cell newcw-foot-left newcw-foot-words">
                                  {wordsBlock}
                                </td>
                              );
                            }
                            if (i === n - 1) {
                              return (
                                <td colSpan={footLead} className="foot-lead-cell newcw-foot-left newcw-foot-terms">
                                  {termsBlock}
                                </td>
                              );
                            }
                            return null;
                          }
                          return i === 0 ? (
                            <td rowSpan={n} colSpan={footLead} className="foot-lead-cell newcw-foot-left">
                              {wordsBlock}
                              {termsBlock}
                            </td>
                          ) : null;
                        })()
                      ) : zohoBand ? (
                        i === 0 ? (
                          <td colSpan={footLead} className="foot-lead-cell zoho-foot-left">
                            {fields.words ? (
                              <div className="zoho-band-block">
                                <div className="invoice-kicker">
                                  <Bi lang={lang} en={`Amount Total Words (${wordsCurrency || "AED"})`} ar="المبلغ كتابة" />
                                </div>
                                <p>{spellNumber(doc.totalAmount, wordsCurrency)}</p>
                              </div>
                            ) : null}
                            {showTerms ? (
                              <div className="zoho-band-block">
                                <div>
                                  <Bi lang={lang} en="Payment terms" ar="شروط الدفع" />: {doc.terms || "Immediate Payment"}
                                </div>
                              </div>
                            ) : null}
                            {showBank && bankParsed.length ? (
                              <div className="zoho-band-block zoho-band-bank">
                                <div className="invoice-kicker">
                                  <Bi lang={lang} en="Bank Details" ar="تفاصيل البنك" /> :
                                </div>
                                {bankParsed.map((line, index) => (
                                  <div key={`${index}-${line.raw}`}>{line.raw}</div>
                                ))}
                              </div>
                            ) : null}
                          </td>
                        ) : null
                      ) : footLead > 0 && !(row.continued && (footRight < 3 || boxedCont)) && (embedBank ? i === 0 : true) ? (
                        embedBank && i === 0 ? (
                          <td rowSpan={footRows.length} colSpan={footLead} className="foot-bank-cell">
                            <div className="invoice-kicker">
                              <Bi lang={lang} en="Bank details" ar="تفاصيل البنك" />
                            </div>
                            <div className="invoice-bank-lines">
                              {bankParsed.map((line, index) => line.label ? (
                                <div key={`${index}-${line.raw}`} className="invoice-bank-line" dir="ltr">
                                  <span className="invoice-bank-label">{line.label}</span>
                                  <span className="invoice-bank-value">{line.value}</span>
                                </div>
                              ) : (
                                <div key={`${index}-${line.raw}`} className="invoice-bank-free">{line.raw}</div>
                              ))}
                            </div>
                          </td>
                        ) : (
                          <td colSpan={footLead} className="foot-lead-cell" />
                        )
                      ) : null}
                      {/* Fix 90: a delivery note has one money column; its "Continued" row would be squeezed into it ("CON…"), so that row spans the whole table. */}
                      <td colSpan={row.continued && (footRight < 3 || boxedCont) ? footLead + footRight : footRight} className={`foot-flex-cell${row.continued && boxedCont ? " foot-continued-box" : ""}${zohoBand ? " zoho-foot-totals" : ""}`}>
                        {(zohoBand ? footRows : [row]).map(total => (
                        <div key={total.key} className={`inv-totals-row${zohoBand && total.grand ? " invoice-foot-grand" : ""}`}>
                          <span className="inv-totals-label">
                            {total.continued ? (
                              opts.carryForward === true ? <Bi lang={lang} en="Carried forward" ar="المنقول" /> : <Bi lang={lang} en="Continued" ar="يتبع" />
                            ) : (
                              total.labelNode || <Bi lang={lang} en={total.labelEn || ""} ar={total.labelAr || ""} />
                            )}
                          </span>
                          <span className="inv-totals-money" dir={total.continued ? "ltr" : undefined}>
                            {total.continued ? (opts.carryForward === true && carriedOut > 0 ? <Money n={carriedOut} mark={mark} /> : "…") : hideMoney ? null : total.amountText ? <span className="inv-amt">{total.amountText}</span> : <Money n={total.amount || 0} mark={mark} />}
                          </span>
                        </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                  {newcw && cwv === 2 && isLast && footLead > 0 && showTerms && showBank && bankParsed.length ? (
                    <tr className="invoice-foot-row newcw-terms-line">
                      <td colSpan={colCount} className="foot-lead-cell newcw-foot-left">
                        <span className="newcw-foot-k">
                          <Bi lang={lang} en="Payment Terms:" ar="شروط الدفع:" />
                        </span>
                        <span className="newcw-foot-v">{doc.terms || "AS AGREED"}</span>
                      </td>
                    </tr>
                  ) : null}
                </tfoot>
              </table>
            </div>
            {isLast && !hideMoney && !newcw && !zohoBand && (fields.words || (layout === "zoho" && showTerms)) ? (
              <section className={`invoice-bottom${isLast ? "" : " invoice-bottom-continued"}`} style={layout === "zoho" || boxed || modern ? undefined : BOX_EDGE}>
                {layout === "zoho" && isLast ? (
                  <div className="zoho-pay-row">
                    {showTerms ? (
                      <div className="zoho-pay">
                        <div>
                          <Bi lang={lang} en="Payment terms" ar="شروط الدفع" />: {doc.terms || "Immediate Payment"}
                        </div>
                        <div>
                          <Bi lang={lang} en="Payment Communication" ar="مرجع الدفع" />: {doc.no}
                        </div>
                      </div>
                    ) : (
                      <div />
                    )}
                    {fields.words ? (
                      <div className="zoho-words">
                        <div className="invoice-kicker">
                          <Bi lang={lang} en={`Amount Total Words (${wordsCurrency || "AED"})`} ar="المبلغ كتابة" />
                        </div>
                        <p>{spellNumber(doc.totalAmount, wordsCurrency)}</p>
                      </div>
                    ) : null}
                  </div>
                ) : fields.words ? (
                  <div className="invoice-words">
                    <div className="invoice-kicker">
                      <Bi lang={lang} en="Amount in words" ar="المبلغ كتابة" />
                    </div>
                    <p>
                      {isLast ? (
                        spellNumber(doc.totalAmount, wordsCurrency)
                      ) : (
                        <Bi lang={lang} en="Continued on next page" ar="يتبع في الصفحة التالية" />
                      )}
                    </p>
                  </div>
                ) : null}
              </section>
            ) : null}
            {layout === "zoho" && isLast && !zohoBand && showBank && bankParsed.length ? (
              <section className="zoho-bank">
                <div className="invoice-kicker">
                  <Bi lang={lang} en="Bank Details" ar="تفاصيل البنك" /> :
                </div>
                {bankParsed.map((line, index) => (
                  <div key={`${index}-${line.raw}`}>{line.raw}</div>
                ))}
              </section>
            ) : null}
            {newcw && isLast && !voucher && !hideMoney && cwv === 1 && showBank && bankParsed.length ? (
              <section className="newcw-terms">
                <div className="invoice-kicker">
                  <Bi lang={lang} en="Bank Account Details:" ar="تفاصيل الحساب البنكي:" />
                </div>
                <div className="newcw-terms-body">
                  {bankParsed.map((line, index) => (
                    <div key={`${index}-${line.raw}`} dir="ltr">
                      {line.raw}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {newcw && isLast && !voucher && !hideMoney && (cwv === 2 || cwv === 4) ? (() => {
              // Fix 116, below the totals. Trade Compact: the bank box (the payment terms take its place when the bank details are not ticked;
              // with the bank details ticked the terms are one line under the totals). Trade Split: payment terms and bank side by side in two
              // equal boxes (one box over the full width when only one of them is ticked).
              const hasBank = showBank && bankParsed.length > 0;
              const bankInner = (
                <>
                  <div className="invoice-kicker">
                    <Bi lang={lang} en="Bank Account Details:" ar="تفاصيل الحساب البنكي:" />
                  </div>
                  <div className="newcw-terms-body">
                    {bankParsed.map((line, index) => (
                      <div key={`${index}-${line.raw}`} dir="ltr">
                        {line.raw}
                      </div>
                    ))}
                  </div>
                </>
              );
              const termsInner = (
                <>
                  <div className="invoice-kicker">
                    <Bi lang={lang} en="Payment Terms:" ar="شروط الدفع:" />
                  </div>
                  <div className="newcw-terms-body">{doc.terms || "AS AGREED"}</div>
                </>
              );
              if (cwv === 4) {
                if (!hasBank && !showTerms) return null;
                return (
                  <section className={`newcw-pair${hasBank && showTerms ? " two" : ""}`}>
                    {showTerms ? <div className="newcw-pair-box">{termsInner}</div> : null}
                    {hasBank ? <div className="newcw-pair-box">{bankInner}</div> : null}
                  </section>
                );
              }
              if (hasBank) return <section className="newcw-terms">{bankInner}</section>;
              return showTerms ? <section className="newcw-terms">{termsInner}</section> : null;
            })() : null}
            {isLast && !voucher && showTerms && layout !== "zoho" && !newcw ? (
              <section className="invoice-extra-boxes single" style={boxed || modern ? undefined : BOX_EDGE}>
                <div className="invoice-extra-box">
                  <div className="invoice-kicker">
                    <Bi lang={lang} en="Payment terms" ar="شروط الدفع" />
                  </div>
                  <p className="invoice-extra-body">{doc.terms || "AS AGREED"}</p>
                </div>
              </section>
            ) : null}
            {showSigs ? (
            <footer className="invoice-a4-foot">
              {opts.received ? (
                <div className="sign-box" style={baselineBox}>
                  <div className="sign-space" />
                  <div className="sign-box-line" />
                  <div className="sign-box-label" style={baselineLabel}>
                    <Bi lang={lang} en="Received by" ar="استلم بواسطة" />
                  </div>
                </div>
              ) : null}
              {opts.delivered ? (
                <div className="sign-box" style={baselineBox}>
                  <div className="sign-space" />
                  <div className="sign-box-line" />
                  <div className="sign-box-label" style={baselineLabel}>
                    <Bi lang={lang} en="Delivered by" ar="سلّم بواسطة" />
                  </div>
                </div>
              ) : null}
              {opts.signCustomer ? (
                <div className="sign-box sign-box-customer" style={{ ...signShift(opts.custSignX, opts.custSignY), ...baselineBox }}>
                  {newcw ? (
                    <div className="newcw-sign-cap">
                      <Bi lang={lang} en="Customer’s Seal & Signature:" ar="ختم وتوقيع العميل:" />
                    </div>
                  ) : null}
                  <div className="sign-space" />
                  <div className="sign-box-line" />
                  <div className="sign-box-label" style={baselineLabel}>
                    {opts.custSignText && opts.custSignText.trim() !== "Customer Signature" ? (
                      opts.custSignText
                    ) : (
                      <Bi lang={lang} en="Customer Signature" ar="توقيع العميل" />
                    )}
                  </div>
                </div>
              ) : null}
              {opts.signCompany ? (
                <div className="sign-box sign-box-company" style={{ ...signShift(opts.signX, opts.signY), ...baselineBox }}>
                  {newcw ? (
                    <div className="newcw-sign-cap" dir="ltr">
                      For {settings.company_name}:
                    </div>
                  ) : null}
                  <div className="sign-space" style={baselineSpace}>
                    {showStamp && showMarks && settings.stamp_url && (
                      <img src={settings.stamp_url} alt="" className="sign-stamp" style={markImage(stampPt, stampOff, stampOffY)} />
                    )}
                    {settings.signature_url && showMarks && (
                      <img src={settings.signature_url} alt="" className="sign-autograph" style={markImage(signPt, signOff, signOffY)} />
                    )}
                  </div>
                  <div className="sign-box-line" />
                  <div className="sign-box-label" style={baselineLabel}>
                    {opts.signText && opts.signText.trim() !== "Authorized Signature" ? (
                      opts.signText
                    ) : (
                      <Bi lang={lang} en="Authorized Signature" ar="التوقيع المعتمد" />
                    )}
                  </div>
                </div>
              ) : null}
            </footer>
            ) : null}
            {layout === "zoho" && isLast ? (
              <div className="zoho-legal">
                <div>{settings.company_name}</div>
                <div>
                  {[settings.address, settings.phone ? `Phone: ${settings.phone}` : "", settings.email ? `Email: ${settings.email}` : ""]
                    .filter(Boolean)
                    .join(" | ")}
                </div>
              </div>
            ) : null}
            {modern === "number" && showFullHeader && hasContacts ? <div className="modern-contact">{contactLines}</div> : null}
            {page.isLast && kind === "invoice" && doc.receivedInFull === true && paidStampShown(opts, settings) ? <PaidStamp config={opts.paidStamp || PAID_DEFAULTS} date={doc.paidOn || doc.date} arabicOk={lang !== "en"} /> : null}
            {footerLine(px, pageIndex + 1, pageCount) ? <div className="px-footer" dir="ltr">{footerLine(px, pageIndex + 1, pageCount)}</div> : null}
          </article>
        );
      })}
    </>
  );
}

function tableColClass(col: InvoiceTableCol) {
  if (col === "sn") return "col-sn";
  if (col === "partNo") return "col-part";
  if (col === "extra") return "col-extra";
  if (col === "desc") return "col-desc";
  if (col === "qty") return "col-qty";
  if (col === "unit") return "col-uom";
  if (col === "unitPrice") return "col-unit";
  if (col === "amount") return "col-amt";
  if (col === "vatPct") return "col-vatpct";
  if (col === "vat") return "col-vat";
  return "col-total";
}

function tableColHeader(col: InvoiceTableCol, lang: InvoiceLang, labels?: { en: string; ar: string }, stack?: boolean) {
  const text = labels || headerLabel(col, undefined);
  return <Bi lang={lang} en={text.en} ar={text.ar} stack={stack} />;
}

function tableColCell(col: InvoiceTableCol, it: PrintLine, sn: number, layout: InvoiceLayout, mark: string, extraSource?: ExtraColSource) {
  if (col === "sn") return sn;
  // Fix 440: the extra column (empty to write on, or a value of the item)
  if (col === "extra") {
    if (extraSource === "hs") return String(it.hsnCode || "").trim();
    if (extraSource === "nameAr") return <span dir="rtl">{String(it.nameAr || "").trim()}</span>;
    if (extraSource === "code") return String(it.code || "").trim();
    return "";
  }
  if (col === "partNo") return it.code || "—";
  if (col === "desc") {
    if (isNewCw(layout)) return <LineDesc it={it} itemClass="newcw-item" />;
    return <LineDesc it={it} />;
  }
  if (col === "qty") {
    return layout === "zoho" ? `${Number(it.quantity).toFixed(2)} ${it.unit || "Pcs"}` : it.quantity;
  }
  if (col === "unit") return String(it.unit || "").trim();
  if (col === "unitPrice") return <Money n={it.unitPrice} mark={mark} role="detail" />;
  if (col === "amount") return <Money n={it.amount} mark={mark} role="detail" />;
  if (col === "vatPct") {
    if (it.vatRate == null || !Number.isFinite(Number(it.vatRate))) return "";
    const n = Math.round(Number(it.vatRate) * 100) / 100;
    const text = Math.abs(n - Math.round(n)) < 0.001 ? String(Math.round(n)) : String(n);
    return `${text}%`;
  }
  if (col === "vat") return <Money n={it.vatAmount} mark={mark} role="detail" />;
  return <Money n={Number(it.amount || 0) + Number(it.vatAmount || 0)} mark={mark} role="detail" />;
}

