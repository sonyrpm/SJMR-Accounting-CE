/**
 * Everything an India GST invoice sheet prints, worked out from the document and the settings: title, copy label,
 * item rows, tax rows (combined or expanded), tax summary by HSN / rate, words, PAN, UPI id, and the page split.
 * No React here, so tests can call it. It never changes a figure; it arranges figures the document already holds.
 */
import { GST_COL_MM, gstFittedColumns } from "./gst-fit.ts";
import { money, moneyDecimals } from "./money.ts";
import { supplyDeclaration } from "./tax/packs/in/export-supply.ts";
import { gstState } from "./tax/packs/in/states.ts";
import { spellNumber } from "./spell-number.ts";
import { knownCurrency } from "./currency.ts";
import { amountLocale, invoiceDecimals } from "./amount-format.ts";
import { currencyDisplay, symbolVisible } from "./currency-display.ts";
import { asTextSize, currencyMarkUrl, parsePrintOpts, sizeToItemPt, type PrintDoc, type PrintLine } from "./invoice-theme.ts";
import { asCopySet, GST_COPY_SETS, hasShipTo, type GstExtra } from "./gst-extra.ts";
import { GST_COL_ORDER, resolveGstView, visibleWidths, type GstViewResolved } from "./gst-view.ts";
import type { Setting } from "./types.ts";
import { marginsActive, narrowColumnsMm, pageExtrasFigureScale, pageExtrasFontFactor, pageExtrasSideMm, parsePageExtras, type PageExtras } from "./page-extras.ts";
import { normalizeRoundOffPolicy } from "./round-off.ts";
import { stripHsnFromDescription, stripHsnFromExtra } from "./print-hsn-desc.ts";
import {
  bankLinesWithoutUpi,
  displayTaxLines,
  gstPan,
  paginateGst,
  summarizeGstTax,
  summaryComponents,
  totalTaxOf,
  upiFromBank,
  upiPayUri,
  type GstPlan,
  type GstSummaryRow,
  type TaxLine,
} from "./gst-layouts.ts";

/** Documents the GST layouts draw. Any other document (receipt, payment, purchase, delivery note) keeps the normal layout. */
export const GST_SHEET_KINDS = ["invoice", "proforma", "quotation", "credit-note", "debit-note"] as const;
export type GstSheetKind = (typeof GST_SHEET_KINDS)[number];
export const isGstSheetKind = (kind: string): kind is GstSheetKind => (GST_SHEET_KINDS as readonly string[]).includes(kind);

export const DEFAULT_GST_DECLARATION = "We declare that this invoice shows the actual price of the goods / services described and that all particulars are true and correct.";
/** Fix 351: the default declaration names the document it is printed on (a credit note is not an invoice). A text typed in Invoice Design still wins. */
export function defaultDeclarationFor(kind: string): string {
  if (kind === "credit-note") return "We declare that this credit note shows the actual value of the goods / services concerned and that all particulars are true and correct.";
  if (kind === "debit-note") return "We declare that this debit note shows the actual value of the goods / services concerned and that all particulars are true and correct.";
  if (kind === "proforma" || kind === "quotation") return "We declare that this document shows the actual price of the goods / services described and that all particulars are true and correct.";
  return DEFAULT_GST_DECLARATION;
}
/** Fix 351: the label of the document date and the closing line follow the kind (before: always "Invoice Date" / "Computer Generated Invoice"). */
export const DATE_LABELS: Record<string, string> = {
  invoice: "Invoice Date", proforma: "Proforma Date", quotation: "Quotation Date", "credit-note": "Credit Note Date", "debit-note": "Debit Note Date",
};
export const GENERATED_LINES: Record<string, string> = {
  invoice: "This is a Computer Generated Invoice", proforma: "This is a Computer Generated Proforma Invoice", quotation: "This is a Computer Generated Quotation",
  "credit-note": "This is a Computer Generated Credit Note", "debit-note": "This is a Computer Generated Debit Note",
};

const TITLES: Record<GstSheetKind, string> = {
  invoice: "TAX INVOICE",
  proforma: "PROFORMA INVOICE",
  quotation: "QUOTATION",
  "credit-note": "CREDIT NOTE",
  "debit-note": "DEBIT NOTE",
};
const NO_LABELS: Record<GstSheetKind, string> = {
  invoice: "Invoice No.",
  proforma: "Proforma No.",
  quotation: "Quotation No.",
  "credit-note": "Credit Note No.",
  "debit-note": "Debit Note No.",
};

export type GstSheetItem = PrintLine & { sn: number; display: string; extra: string; taxable: number; tax: number; lineTotal: number };

export type GstSheetModel = {
  kind: GstSheetKind;
  title: string;
  noLabel: string;
  dateLabel: string;
  generatedLine: string;
  copyLabel: string;
  currency: string;
  fmt: (n: number) => string;
  fontPt: number;
  /** Items split over pages. broughtIn / carriedOut = running total carried forward (Fix 104; 0 when the option is off). */
  pages: (GstPlan<GstSheetItem> & { broughtIn: number; carriedOut: number })[];
  sumQty: number;
  sumTaxable: number;
  taxRows: TaxLine[];
  totalTax: number;
  discount: number;
  /** Taxable value of the invoice (subtotal less discount). */
  taxable: number;
  roundOff: number;
  /** Fix 412: the 'before round off' row (label and amount), or null when hidden or there is no round off. */
  beforeRound: { label: string; amount: number } | null;
  total: number;
  words: string;
  companyPan: string;
  buyerPan: string;
  placeText: string;
  /** "Maharashtra, Code : 27" for the seller and for the place of supply (Standard style). */
  companyStateText: string;
  placeStateText: string;
  taxWords: string;
  summary: GstSummaryRow[];
  summaryComponents: string[];
  showSummary: boolean;
  /** Bank lines without the UPI line. */
  bank: string[];
  upiId: string;
  upiUri: string;
  declaration: string;
  showDiscountColumn: boolean;
  reverseCharge: boolean;
  /** "Expand item table down to the signature line" of this layout; off = the totals follow the last item row. */
  expand: boolean;
  /** Fix 104: signature boxes / stamp also on pages before the last (the layout's options; default last page only). */
  sigOnCont: boolean;
  stampOnCont: boolean;
  carryForward: boolean;
  /** Fix 357: ship-to (consignee) block, transport cells, e-way bill and the e-invoice answer (IRN / Ack / signed QR). Empty = nothing printed. */
  shipTo: { name: string; address: string; gstin: string; state: string } | null;
  transport: { label: string; value: string }[];
  eInvoice: { irn: string; ackNo: string; ackDate: string; qr: string } | null;
  /** Fix 366: the e-way bill sheet (null = not printed): only for an invoice with an e-way bill number and the option on. */
  eWay: { no: string; mode: string; distance: string; generated: string; validTill: string; vehicleNo: string; generatedBy: string } | null;
  /** Fix 359: the options of the GST group, resolved (what prints, what is left out, the headings). */
  v: GstViewResolved;
  /** Fix 359: text for the optional website / time / notes lines (empty = not printed). */
  websiteText: string;
  timeText: string;
  notesText: string;
  /** Fix 357: one label per printed copy ("ORIGINAL FOR RECIPIENT" ...); a single entry when the invoice is printed once. */
  copies: string[];
  /** Fix 311: widened figure columns in millimetres (undefined = the layout's own columns). */
  colsMm?: number[];
  /** Fix 311: padding of the number cells (pt) when a gap is set with the tick on. */
  numberGapPt?: number | null;
  /** Fix 439: fonts, footer line, margins / letterhead paper. */
  pageExtras: PageExtras;
};

/** Height of the signature strip printed on a page before the last, and of the "Brought forward" row (millimetres). */
export const GST_CONT_SIGN_MM = 22;
export const GST_BROUGHT_MM = 7.5;

const SUMMARY_ROW_MM = 4.6;

/** 2026-11-17 -> 17/11/2026 (the transport dates are saved as plain dates). */
function formatYmd(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
}

/** Taxable value, tax and total of one line, from the stored component rows (else from the line itself). */
function lineFigures(it: PrintLine): { taxable: number; tax: number; lineTotal: number } {
  const taxable = it.taxParts?.length ? Number(it.taxParts[0].taxable) : Number(it.amount || 0);
  const tax = it.taxParts?.length ? money(it.taxParts.reduce((s, p) => s + Number(p.amount || 0), 0)) : Number(it.vatAmount || 0);
  return { taxable, tax, lineTotal: money(taxable + tax) };
}

function stateText(code: string | null | undefined): string {
  const st = gstState(code);
  return st ? `${st.name}, Code : ${st.code}` : "";
}

/** Item-space budget (millimetres) of a sheet of one layout. Measured on the drawn sheet; a screenshot test keeps them honest. */
export const GST_BUDGET = {
  // Fix 104: re-measured on the drawn sheets (Chromium print, 2 tax rows, bank + UPI); head / lastFixed carry 1 to 2 mm to spare, the row pad 0.1 mm
  "gst-sample1": { frame: 280, head: 74, cont: 8, lastFixed: 101, charsPerLine: 40 },
  "gst-tally": { frame: 280, head: 75, cont: 8, lastFixed: 81, charsPerLine: 40 },
  "gst-zoho": { frame: 280, head: 71, cont: 8, lastFixed: 85, charsPerLine: 40, pad: 3.1 },
  "gst-sample2": { frame: 280, head: 74, cont: 8, lastFixed: 101, charsPerLine: 40 },
  "gst-professional": { frame: 280, head: 62, cont: 8, lastFixed: 83, charsPerLine: 30, pad: 3.1 },
} as const;

/** Fix 412: the "before round off" row of the totals (the policy decides whether it shows and how it is named). */
export function beforeRoundRow(settings: Setting, doc: PrintDoc, total: number): { label: string; amount: number } | null {
  const round = Number(doc.roundOffAmount || 0);
  if (Math.abs(round) <= 0.005) return null;
  const policy = normalizeRoundOffPolicy(settings.round_off_policy || "");
  if (!policy.showBefore) return null;
  const before = doc.totalBeforeRoundOff == null ? total - round : Number(doc.totalBeforeRoundOff);
  return { label: policy.beforeLabel, amount: before };
}

export function buildGstModel(kind: GstSheetKind, layout: keyof typeof GST_BUDGET, settings: Setting, doc: PrintDoc): GstSheetModel {
  const opts = parsePrintOpts(settings.invoice_print_opts);
  const currency = String(settings.currency || "INR");
  const decimals = invoiceDecimals(settings.invoice_decimals, moneyDecimals());
  const locale = amountLocale(currency);
  const fmt = (n: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Number(n) || 0);
  const fontPt = opts.itemFontPt || Math.min(9, sizeToItemPt(asTextSize(settings.invoice_text_size)));

  const display = opts.gstTaxDisplay || "expanded";
  const sourceRows: TaxLine[] = doc.taxLines?.length ? doc.taxLines : doc.vatAmount ? [{ label: "GST", amount: Number(doc.vatAmount) }] : [];
  const taxRows = displayTaxLines(sourceRows, display);
  const totalTax = totalTaxOf(sourceRows);

  const lines = doc.items || [];
  const summary = summarizeGstTax(lines);
  const distinct = summary.length;
  const showSummary = typeof opts.gstTaxSummary === "boolean" ? opts.gstTaxSummary : distinct > 1;

  const bankAll = settings.bank_details;
  const upiId = opts.gstShowQr === false ? "" : upiFromBank(bankAll);
  const total = Number(doc.totalAmount || 0);
  const upiUri = upiId && kind === "invoice" ? upiPayUri({ upiId, payee: settings.company_name || "", amount: total, note: doc.no || "Invoice" }) : "";

  const items: GstSheetItem[] = lines.map((it, i) => ({
    ...it,
    sn: i + 1,
    display: stripHsnFromDescription(it.description, it.hsnCode),
    extra: stripHsnFromExtra(it.extraDesc, it.hsnCode),
    ...lineFigures(it),
  }));

  const budget = GST_BUDGET[layout];
  // Fix 311: "Widen number columns to fit big amounts" (this layout's option; off = the layout's own columns)
  const markDisplay = currencyDisplay();
  const markOn = Boolean(currencyMarkUrl(settings.currency_symbol, settings.currency));
  const markShown = (role: "detail" | "total") => markOn && symbolVisible(role, markDisplay);
  const markWide = markDisplay.scalePct / 100;
  const sumQtyFit = money(lines.reduce((s, it) => s + Number(it.quantity || 0), 0));
  const fitted = opts.fitNumbers && layout in GST_COL_MM
    ? gstFittedColumns({
        layout: layout as keyof typeof GST_COL_MM,
        items,
        fmt,
        sumQty: sumQtyFit,
        sumTaxable: money(lines.reduce((s, it) => s + Number(it.amount || 0), 0)),
        total,
        discount: Number(doc.discount || 0),
        roundOff: Number(doc.roundOffAmount || 0),
        taxAmounts: taxRows.map((t) => Number(t.amount || 0)),
        // Fix 314: room for the currency mark where Settings > Currency shows it
        markEm: markShown("total") ? markWide : 0,
        detailMarkEm: markShown("detail") ? markWide + 0.3 : 0,
        fontPt,
        gapPt: opts.numberGapPt,
        emScale: pageExtrasFigureScale(parsePageExtras(opts.pageExtras)),
      })
    : null;
  const extra: Partial<GstExtra> = doc.gstExtra || {};
  const shipTo = hasShipTo(extra) ? { name: String(extra.shipName || ""), address: String(extra.shipAddress || ""), gstin: String(extra.shipGstin || ""), state: String(extra.shipState || "") } : null;
  const transport = [
    ["Dispatch Doc No.", extra.dispatchDocNo], ["Dispatched through", extra.dispatchedThrough], ["Destination", extra.destination],
    ["Bill of Lading/LR-RR No.", extra.lrNo], ["Motor Vehicle No.", extra.vehicleNo], ["Terms of Delivery", extra.deliveryTerms],
    ["Delivery Note Date", extra.deliveryNoteDate ? formatYmd(extra.deliveryNoteDate) : ""],
    ["e-Way Bill No.", extra.eWayNo], ["e-Way Bill Date", extra.eWayDate ? formatYmd(extra.eWayDate) : ""],
  ].filter((x): x is [string, string] => Boolean(x[1])).map(([label, value]) => ({ label, value }));
  const eInvoice = extra.irn || extra.ackNo || extra.signedQr
    ? { irn: String(extra.irn || ""), ackNo: String(extra.ackNo || ""), ackDate: extra.ackDate ? formatYmd(extra.ackDate) : "", qr: String(extra.signedQr || "") }
    : null;
  const v = resolveGstView(layout, opts.gstView, opts.gstHideQtyRate === true);
  const notesText = v.notes ? String(doc.notes || "").trim() : "";
  // room the optional blocks take on the last page: notes lines, the Received / Delivered strip, a customer signature box where the layout had none
  const lastExtraMm = (notesText ? 3 + 3.8 * Math.max(1, Math.ceil(notesText.length / 95)) : 0) + (v.received || v.delivered ? 14 : 0) + (layout === "gst-tally" && v.signCustomer ? 10 : 0);
  // the header grows with the extra blocks: the left column takes the ship-to, the right grid the transport cells (its first rows were empty room), the strip the IRN / QR
  // Fix 362: how much taller the header becomes with the extra blocks. Measured on the drawn sheets (Chromium print) and rounded up with a
  // little spare, because a page that is too optimistic hides item rows behind the totals. The ship-to block and the transport cells sit
  // side by side on Standard, GST Tax Invoice and Corporate (the taller one counts); the e-invoice strip is added.
  const addrLines = shipTo ? String(shipTo.address || "").split(/\n+/).filter(Boolean).reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 44)), 0) : 0;
  const shipLines = shipTo ? (shipTo.name ? 1 : 0) + addrLines + (shipTo.gstin ? 1 : 0) + (shipTo.state ? 1 : 0) : 0;
  const nT = transport.length;
  const irnText = eInvoice && !eInvoice.qr;
  let infoExtraMm: number;
  let irnMm: number;
  if (layout === "gst-professional") {
    // cards row (bill to / ship to) + a 5-column band of details; the QR sits beside the title, the IRN is one line
    const cells = 4 + (v.doNo && doc.doNo ? 1 : 0) + (v.poNo && doc.poNo ? 1 : 0) + (v.terms && doc.terms ? 1 : 0) + nT + (doc.invoiceNo ? 1 : 0);
    infoExtraMm = shipTo || nT ? 17 + 7.6 * Math.max(0, Math.ceil(cells / 5) - 2) + (shipLines > 4 ? 4 * (shipLines - 4) : 0) : 0;
    irnMm = eInvoice ? (eInvoice.qr ? 11 : 7) : 0;
  } else {
    const ship = !shipTo ? 0 : layout === "gst-tally" ? 9 + 4 * shipLines : layout === "gst-zoho" ? 8.3 + 4 * shipLines : 2 + 4.8 * Math.max(0, shipLines - 3);
    const trans = !nT ? 0 : layout === "gst-tally" ? Math.max(0, 6.8 * nT - 10) + 2 : layout === "gst-zoho" ? 5.9 * nT + 2 : Math.max(2, 6.8 * nT - 6) + 2;
    infoExtraMm = Math.max(ship, trans);
    irnMm = eInvoice ? (irnText ? 15.5 : 27) : 0;
  }
  const headExtraMm = infoExtraMm + irnMm;
  const copySet = kind === "invoice" ? asCopySet(opts.gstCopySet) : "single";
  const padMm = "pad" in budget ? budget.pad : 1.8;
  const summaryMm = showSummary ? 12 + (summary.length + 1) * SUMMARY_ROW_MM : 0;
  const rowsExtraMm = Math.max(0, taxRows.length - 2) * 5;
  const sigOnCont = opts.sigLastOnly === false;
  const carryForward = opts.carryForward === true;
  // Fix 439: an extra top / bottom margin makes the page frame shorter by the same millimetres
  const px = parsePageExtras(opts.pageExtras);
  // side margins: the Description column gives up the width (the figures keep theirs)
  const sideMm = pageExtrasSideMm(px);
  const wideCols: number[] = fitted ? fitted.mm : [...GST_COL_MM[layout]];
  const narrowCols = sideMm ? narrowColumnsMm(wideCols, 1, sideMm) : null;
  // a narrow Description loses more room to word breaks, so the plan counts with 15 % to spare
  const sideFactor = narrowCols ? (narrowCols[1] / Math.max(1, wideCols[1])) * 0.85 : 1;
  const frameMm = budget.frame - (marginsActive(px) ? px.topMm + px.bottomMm : 0);
  const plan = paginateGst(items, {
    midMm: frameMm - budget.head - headExtraMm - budget.cont - (sigOnCont ? GST_CONT_SIGN_MM : 0),
    lastMm: Math.max(20, frameMm - budget.head - headExtraMm - budget.lastFixed - summaryMm - rowsExtraMm - lastExtraMm),
    fontPt,
    charsPerLine: Math.max(8, Math.floor(budget.charsPerLine * (fitted ? fitted.descFactor : 1) * sideFactor * pageExtrasFontFactor(px))),
    padMm,
    maxRows: opts.maxRows || 0,
    minLastRows: opts.minLastRows || 0,
    broughtMm: carryForward ? GST_BROUGHT_MM : 0,
  });
  let running = 0;
  const pages = plan.map((p) => {
    const broughtIn = carryForward ? running : 0;
    running = money(running + p.items.reduce((s, it) => s + it.lineTotal, 0));
    return { ...p, broughtIn, carriedOut: carryForward && !p.isLast ? running : 0 };
  });

  const placeName = String(doc.placeOfSupplyName || "").trim();
  const placeCode = String(doc.placeOfSupplyCode || "").trim();
  const place = placeName ? (placeCode ? `${placeName} ( ${placeCode} )` : placeName) : "";

  const discount = Number(doc.discount || 0);
  return {
    kind,
    title: kind === "invoice" && settings.invoice_title_en ? settings.invoice_title_en : TITLES[kind],
    noLabel: NO_LABELS[kind],
    dateLabel: DATE_LABELS[kind] || "Date",
    generatedLine: GENERATED_LINES[kind] || "This is a Computer Generated Document",
    copyLabel: opts.gstCopyLabel === undefined ? (kind === "invoice" ? "ORIGINAL FOR RECIPIENT" : "") : opts.gstCopyLabel,
    currency,
    fmt,
    fontPt,
    pages,
    sumQty: money(lines.reduce((s, it) => s + Number(it.quantity || 0), 0)),
    sumTaxable: money(lines.reduce((s, it) => s + Number(it.amount || 0), 0)),
    taxRows,
    totalTax,
    discount,
    taxable: money(Number(doc.subtotal || 0) - discount),
    roundOff: Number(doc.roundOffAmount || 0),
    beforeRound: beforeRoundRow(settings, doc, total),
    total,
    words: spellNumber(total, knownCurrency(currency)).toUpperCase(),
    companyPan: gstPan(settings.vat_trn),
    buyerPan: gstPan(doc.customerTrn),
    placeText: place,
    companyStateText: stateText(settings.state_code),
    placeStateText: placeName ? (placeCode ? `${placeName}, Code : ${placeCode}` : placeName) : "",
    taxWords: spellNumber(totalTax, knownCurrency(currency)).toUpperCase(),
    summary,
    summaryComponents: summaryComponents(summary),
    showSummary,
    bank: v.bank ? bankLinesWithoutUpi(bankAll) : [],
    upiId,
    upiUri,
    declaration: [doc.supplyType ? supplyDeclaration(doc.supplyType) : "", opts.gstDeclaration?.trim() ? opts.gstDeclaration : defaultDeclarationFor(kind)].filter(Boolean).join(" "),
    showDiscountColumn: false,
    reverseCharge: Boolean(doc.reverseCharge),
    expand: opts.expandTable !== false,
    sigOnCont,
    stampOnCont: opts.stampLastOnly === false,
    carryForward,
    shipTo,
    transport,
    eInvoice,
    eWay: kind === "invoice" && opts.gstEwaySheet === true && /^\d{12}$/.test(String(extra.eWayNo || "")) ? { no: String(extra.eWayNo), mode: String(extra.eWayMode || ""), distance: String(extra.eWayDistance || ""), generated: String(extra.eWayGenerated || extra.eWayDate || ""), validTill: String(extra.eWayValidTill || ""), vehicleNo: String(extra.vehicleNo || ""), generatedBy: String(settings.vat_trn || "") } : null,
    v,
    websiteText: v.website ? String(settings.website || "").trim() : "",
    timeText: "",
    notesText,
    copies: copySet === "single" ? [opts.gstCopyLabel === undefined ? (kind === "invoice" ? "ORIGINAL FOR RECIPIENT" : "") : opts.gstCopyLabel] : [...GST_COPY_SETS[copySet]],
    colsMm: v.anyHidden ? visibleWidths(narrowCols || (fitted ? fitted.mm : GST_COL_MM[layout]), GST_COL_ORDER[layout] || [], v.col) : narrowCols || (fitted ? fitted.mm : undefined),
    // the gap used for the widths (made smaller when the chosen one leaves no room for the figures)
    pageExtras: px,
    numberGapPt: opts.fitNumbers !== false && opts.numberGapPt != null ? (fitted ? fitted.gapPt : opts.numberGapPt) : null,
  };
}
