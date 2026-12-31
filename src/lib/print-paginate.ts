/** Physical A4 pagination for tax invoices and other full-page documents.
 *  Heights are millimetres — the same units Playwright and the print engine use.
 *  No vh, %, flex-grow, hardcoded "12 items per page", or dummy spacer rows.
 *  Totals / amount-in-words / terms / signatures sit in normal document flow.
 */

import { extraParts } from "./extra-lines.ts";

export const A4_H_MM = 297;
export const PAGE_PAD_TOP_MM = 8;
/** Page edge only. Signature block is in flow, not reserved as bottom padding. */
export const PAGE_PAD_BOTTOM_MM = 8;
export const SAFETY_MM = 3;

export type PrintItemLike = {
  description?: string;
  extraDesc?: string;
  /** Fix 677: printed lines worked out by the caller for its own column width and font (vouchers; may be fractional); set = used as is. */
  lineWeight?: number;
};

export type PaginateCtx = {
  itemFontPt: number;
  totalsFontPt: number;
  halfPage: boolean;
  boxed: boolean;
  showLogo: boolean;
  showBank: boolean;
  showTerms: boolean;
  repeatHeader: boolean;
  voucher: boolean;
  hideMoney: boolean;
  topMm: number;
  expandTable: boolean;
  /** Fix 940: with expandTable: only this much blank space, on the last page, and only when it fits (room for the PAID stamp under the last item). */
  fillOnlyMm?: number;
  /** Fix 311: Description width compared with the layout's normal width (1 = normal). Below 1 when the number columns were widened, so more lines wrap. */
  descFactor?: number;
  /** undefined / true = amount-in-words block present (default, keeps 2026/0004 pagination). */
  showWords?: boolean;
  /** Extra in-table column-total row (delivery note qty total). */
  showColTotal?: boolean;
  /** Extra millimetres when the last page's bank block is taller than the reserved totals rows. */
  bankBlockMm?: number;
  /** Extra header millimetres (tax invoice Customer ID row). */
  metaExtraMm?: number;
  /** Totals rows beyond the five already reserved. Round-off adds the before-round row and the round-off row. */
  extraTotalsRows?: number;
  /** Layout-specific millimetres after the table on every page (Trade signature captions). */
  afterExtraMm?: number;
  /** Layout-specific millimetres on the last page only (Trade terms + bank box). */
  lastExtraMm?: number;
  /** The layout prints the extra description on the item line (Trade), so it adds no line. */
  inlineExtra?: boolean;
  /** Fix 940: the full header and the table heading, worked out exactly (the modern sheets). Replaces headerMm(), theadMm() and calibMm. */
  headMm?: number;
  /** Fix 57: exact millimetres below the item rows (Trade). Replaces the generic estimate when set. */
  footMm?: { last: number; cont: number };
  /**
   * Fix 104: the signature boxes (and their blocks) are drawn on pages before the last. Undefined = true (the old behaviour for
   * callers that do not know the option). false = a page before the last ends with the Continued row only, so it holds more rows.
   */
  sigOnCont?: boolean;
  /** Fix 104: most item rows on one page (0 / undefined = fill the page). */
  maxRows?: number;
  /** Fix 104: the invoice carries totals forward: every page after the first starts with a "Brought forward" row. */
  carryForward?: boolean;
  /** Fix 104: the last page keeps at least this many item rows beside the totals (default 3). */
  minLastRows?: number;
  /** Fix 104: the number of totals rows the last page really prints (subtotal, discount, taxable, tax rows, round-off, total). */
  totalsRows?: number;
  /** Fix 104: millimetres by which this layout's measured header + table head exceed the generic estimate (see CLASSIC_CALIB_MM). */
  calibMm?: number;
  /** Fix 469: millimetres of header that letterhead paper removes from the first page (the company box is not drawn). */
  letterheadSavedMm?: number;
  /** Fix 469: the layout's measured over-reserve (see SPARE_MM); unset = none (half page, receipts and other callers). */
  spare?: { last: number; cont: number };
};

export type PrintPagePlan<T extends PrintItemLike> = {
  items: T[];
  /** Leftover millimetres after real item rows, before the totals block. */
  fillMm: number;
  isLast: boolean;
  showFullHeader: boolean;
};

export function ptToMm(pt: number) {
  return Math.max(0, Number(pt) || 0) * 0.352777778;
}

function pxToMm(px: number) {
  return (Number(px) || 0) * (25.4 / 96);
}

/** One item-table row at the selected item font, matching CSS padding + line-height 1.5. */
export function itemRowMm(itemFontPt: number, weight = 1) {
  // Fix 104: the drawn row is 7.94 mm at 11 pt (line height 1.36); 1.4 keeps a little room
  const line = ptToMm(itemFontPt) * 1.4;
  const padMm = pxToMm(10);
  const one = Math.max(6.2, line + padMm);
  const extra = Math.max(0, weight - 1) * line;
  return one + extra;
}

/** Slightly taller than the painted row — pagination only, so a row never overflows the page. */
export function itemRowMmSafe(itemFontPt: number, weight = 1) {
  return itemRowMm(itemFontPt, weight) + 0.45;
}

export function totalsRowMm(totalsFontPt: number) {
  const line = ptToMm(totalsFontPt) * 1.45;
  const padMm = pxToMm(8);
  return Math.max(6.4, line + padMm);
}

export function itemLineWeight(it: PrintItemLike, inlineExtra = false, itemFontPt = 0, descFactor = 1): number {
  if (typeof it.lineWeight === "number" && Number.isFinite(it.lineWeight) && it.lineWeight >= 1) return it.lineWeight;
  const f = Number.isFinite(descFactor) && descFactor > 0 && descFactor < 1 ? descFactor : 1;
  // Fix 233: extra text under the item, or extra text with several lines, counts each printed line
  const ex = extraParts(it.extraDesc);
  if (ex.text && (ex.below || ex.lines.length > 1)) {
    const perLine = inlineExtra && itemFontPt > 0 ? Math.max(12, Math.floor((60 * f) / (ptToMm(itemFontPt) * 0.55))) : Math.max(12, Math.floor(72 * f));
    const wrap = (s: string) => Math.max(1, Math.ceil(s.length / perLine));
    const desc = String(it.description || "");
    if (ex.below) return wrap(desc) + ex.lines.reduce((n, line) => n + wrap(line), 0);
    return wrap(`${desc} (${ex.lines[0]}`) + ex.lines.slice(1).reduce((n, line) => n + wrap(line), 0);
  }
  let w = 1;
  if (!inlineExtra && String(it.extraDesc || "").trim()) w += 1;
  const extra = String(it.extraDesc || "").trim();
  const chars = String(it.description || "").length + (inlineExtra && extra ? extra.length + 3 : 0);
  if (inlineExtra && itemFontPt > 0) {
    // Trade: Description is about 60 mm wide; bold text ≈ 0.55 em per character.
    const perLine = Math.max(12, Math.floor((60 * f) / (ptToMm(itemFontPt) * 0.55)));
    return Math.max(1, Math.ceil(chars / perLine));
  }
  if (f < 1) {
    // Fix 311: a narrower Description wraps sooner; count every wrapped line
    return w - 1 + Math.max(1, Math.ceil(chars / Math.max(12, Math.floor(72 * f))));
  }
  if (chars > 72) w += 1;
  return w;
}

export function headerMm(opts: { showFullHeader: boolean; boxed: boolean; showLogo: boolean; metaExtraMm?: number }) {
  if (!opts.showFullHeader) return 9;
  const title = opts.boxed ? 12 : 0;
  const head = opts.showLogo ? 25 : 18;
  const meta = 24 + Math.max(0, Number(opts.metaExtraMm) || 0);
  return title + head + meta + 2;
}

export function theadMm() {
  return 8;
}

/** Fix 104: measured on the drawn sheet (words box 12.6 mm, payment-terms box 13.1 mm), with 1 mm to spare. */
export function wordsMm() {
  return 14;
}

export function termsMm(show: boolean) {
  return show ? 14 : 0;
}

/** Customer + authorized signature block (in document flow). */
export function signatureMm(halfPage: boolean) {
  return halfPage ? 28 : 38;
}

export function flowInnerMm(topMm = 0) {
  return A4_H_MM - (PAGE_PAD_TOP_MM + (Number(topMm) || 0)) - PAGE_PAD_BOTTOM_MM - SAFETY_MM;
}

function afterTableMm(ctx: PaginateCtx, isLast: boolean) {
  if (ctx.footMm) return Math.max(0, Number(isLast ? ctx.footMm.last : ctx.footMm.cont) || 0);
  const tr = totalsRowMm(ctx.totalsFontPt || 12);
  const totalsRows = ctx.totalsRows && ctx.totalsRows > 0 ? Math.round(ctx.totalsRows) : 5 + Math.max(0, Math.round(Number(ctx.extraTotalsRows) || 0));
  let h = 0;
  if (!isLast) {
    // Fix 104: a page before the last ends with the Continued row (and the signature strip when the layout shows it there); no words, no terms
    h += tr;
    if (ctx.sigOnCont !== false) h += signatureMm(ctx.halfPage) + 4 + Math.max(0, Number(ctx.afterExtraMm) || 0);
    return h;
  }
  if (!ctx.hideMoney) h += ctx.voucher ? 2 * tr : totalsRows * tr;
  if (!ctx.hideMoney && ctx.showWords !== false) h += wordsMm();
  if (!ctx.voucher && ctx.showTerms) h += termsMm(true);
  if (isLast && ctx.showColTotal) h += tr;
  if (isLast && (ctx.bankBlockMm || 0) > 0) {
    const reserved = ctx.hideMoney ? 0 : ctx.voucher ? 2 * tr : totalsRows * tr;
    h += Math.max(0, (ctx.bankBlockMm || 0) - reserved);
  }
  h += signatureMm(ctx.halfPage) + 4;
  h += Math.max(0, Number(ctx.afterExtraMm) || 0);
  if (isLast) h += Math.max(0, Number(ctx.lastExtraMm) || 0);
  return h;
}

/**
 * Fix 104: header + table-head height of each layout, measured on the drawn sheet (Chromium print), minus what headerMm() and
 * theadMm() guess. The guesses were covered by a large reserve under every page; with that reserve gone from the pages before
 * the last, the real height is needed so no page runs into its bottom margin.
 */
export const CLASSIC_CALIB_MM: Record<string, number> = {
  tally: 5.2, tally2: 4.9, boxed: 3.2, arabic: 14.2, classic: 11.7, compact: 11.7, modern: 9.9, formal: 5.6, zoho: 21, newcw: 10, newcw2: 10, newcw3: 10, newcw4: 10,
};

/**
 * Fix 469: header millimetres that letterhead paper takes away (the company / logo box is not drawn), measured in Chromium
 * print (both languages and English): Trade 28.7, Standard 24.0. 2 mm less is credited, so a page never gets more than is free.
 */
export const LETTERHEAD_SAVED_MM: Record<string, number> = { newcw: 26.5, newcw2: 26.5, newcw3: 26.5, newcw4: 26.5, tally: 22, tally2: 22 };

/**
 * Fix 469: millimetres the generic estimate over-reserves below the item rows, measured per layout in Chromium print
 * (plain A4 and letterhead, English and both languages, invoice / quotation / proforma / credit note / delivery note, 3 / 12 / 40 rows): the smallest blank space seen, less 13 mm (8 mm page edge
 * + 5 mm safety), so the blank filler grows by these millimetres (rows never move to another page because of them).
 */
export const SPARE_MM: Record<string, { last: number; cont: number }> = {
  zoho: { last: 12, cont: 0 },
  newcw: { last: 0, cont: 15 }, newcw2: { last: 0, cont: 15 }, newcw4: { last: 0, cont: 15 },
  newcw3: { last: 8, cont: 15 },
  arabic: { last: 9, cont: 0 },
  formal: { last: 4, cont: 0 },
};

export function tableBodyBudgetMm(ctx: PaginateCtx, isLast: boolean, showFullHeader: boolean) {
  const inner = flowInnerMm(ctx.topMm);
  const calib = showFullHeader ? Math.max(0, Number(ctx.calibMm) || 0) - Math.max(0, Number(ctx.letterheadSavedMm) || 0) : 0;
  const exact = showFullHeader && ctx.headMm ? ctx.headMm : 0;
  const used = exact ? exact + afterTableMm(ctx, isLast) : headerMm({ showFullHeader, boxed: ctx.boxed, showLogo: ctx.showLogo, metaExtraMm: ctx.metaExtraMm }) + theadMm() + calib + afterTableMm(ctx, isLast);
  return Math.max(0, inner - used);
}

function rowsHeightMm<T extends PrintItemLike>(items: T[], itemFontPt: number, safe = false, inlineExtra = false, descFactor = 1) {
  const row = safe ? itemRowMmSafe : itemRowMm;
  return items.reduce((n, it) => n + row(itemFontPt, itemLineWeight(it, inlineExtra, inlineExtra ? itemFontPt : 0, descFactor)), 0);
}

function takeRows<T extends PrintItemLike>(items: T[], budgetMm: number, itemFontPt: number, inlineExtra = false, descFactor = 1) {
  let used = 0;
  let take = 0;
  for (const it of items) {
    const h = itemRowMmSafe(itemFontPt, itemLineWeight(it, inlineExtra, inlineExtra ? itemFontPt : 0, descFactor));
    if (take && used + h > budgetMm) break;
    take += 1;
    used += h;
  }
  return Math.max(items.length ? 1 : 0, take);
}

function fillFor<T extends PrintItemLike>(ctx: PaginateCtx, items: T[], isLast: boolean, showFullHeader: boolean, pageIndex = 0) {
  if (!ctx.expandTable) return { fillMm: 0 };
  // Fix 104: a page after the first carries a "Brought forward" row, which is not one of the items
  const budget = tableBodyBudgetMm(ctx, isLast, showFullHeader) - (ctx.carryForward && pageIndex > 0 ? itemRowMm(ctx.itemFontPt) + 1.5 : 0);
  const used = rowsHeightMm(items, ctx.itemFontPt, false, Boolean(ctx.inlineExtra), ctx.descFactor);
  // Fix 469: the measured over-reserve only lengthens the blank filler; it never moves rows from one page to another
  const spare = ctx.spare ? Math.max(0, Number(isLast ? ctx.spare.last : ctx.spare.cont) || 0) : 0;
  /** Keep a few millimetres so in-flow signatures never clip the 297mm page. */
  const leftover = Math.max(0, budget + spare - used - 6);
  if (ctx.fillOnlyMm) return { fillMm: isLast && leftover >= ctx.fillOnlyMm ? ctx.fillOnlyMm : 0 };
  return { fillMm: leftover >= 2 ? Math.round(leftover * 10) / 10 : 0 };
}

export function paginatePrintItems<T extends PrintItemLike>(items: T[], ctx: PaginateCtx): PrintPagePlan<T>[] {
  const list = Array.isArray(items) ? items : [];
  if (ctx.halfPage) {
    return [{ items: list, fillMm: 0, isLast: true, showFullHeader: true }];
  }
  if (!list.length) {
    const fill = fillFor(ctx, [], true, true);
    return [{ items: [], fillMm: fill.fillMm, isLast: true, showFullHeader: true }];
  }

  const pages: PrintPagePlan<T>[] = [];
  const cap = Math.max(0, Math.round(Number(ctx.maxRows) || 0));
  const minLast = Math.max(1, Math.round(Number(ctx.minLastRows ?? 3)));
  let remaining = list.slice();
  let pageIndex = 0;
  let guard = 0;
  while (remaining.length && guard < 80) {
    guard += 1;
    const showFullHeader = pageIndex === 0 || Boolean(ctx.repeatHeader);
    const broughtMm = ctx.carryForward && pageIndex > 0 ? itemRowMm(ctx.itemFontPt) + 1.5 : 0;
    const lastBudget = tableBodyBudgetMm(ctx, true, showFullHeader) - broughtMm;
    const remH = rowsHeightMm(remaining, ctx.itemFontPt, true, Boolean(ctx.inlineExtra), ctx.descFactor);
    if (remH <= lastBudget && (cap <= 0 || remaining.length <= cap)) {
      const fill = fillFor(ctx, remaining, true, showFullHeader, pageIndex);
      pages.push({ items: remaining, fillMm: fill.fillMm, isLast: true, showFullHeader });
      remaining = [];
      break;
    }
    const contBudget = tableBodyBudgetMm(ctx, false, showFullHeader) - broughtMm;
    let take = takeRows(remaining, contBudget, ctx.itemFontPt, Boolean(ctx.inlineExtra), ctx.descFactor);
    if (cap > 0) take = Math.min(take, cap);
    // Fix 104: the last page keeps at least minLast rows (never a lone row with the totals), taken from this page's end
    const keep = Math.min(minLast, remaining.length - 1);
    if (remaining.length - take < keep) take = remaining.length - keep;
    if (take < 1) take = 1;
    const chunk = remaining.slice(0, take);
    const fill = fillFor(ctx, chunk, false, showFullHeader, pageIndex);
    pages.push({ items: chunk, fillMm: fill.fillMm, isLast: false, showFullHeader });
    remaining = remaining.slice(take);
    pageIndex += 1;
  }
  if (remaining.length) {
    const showFullHeader = pageIndex === 0 || Boolean(ctx.repeatHeader);
    const fill = fillFor(ctx, remaining, true, showFullHeader, pageIndex);
    pages.push({ items: remaining, fillMm: fill.fillMm, isLast: true, showFullHeader });
  }
  // Fix 677: when the last page's foot leaves no room for even one row, the last row went to a page before the last and no
  // page carried the totals and signatures. They now get a page of their own.
  if (pages.length && !pages[pages.length - 1].isLast) {
    const showFullHeader = pageIndex === 0 || Boolean(ctx.repeatHeader);
    pages.push({ items: [] as T[], fillMm: 0, isLast: true, showFullHeader });
  }
  return pages.length ? pages : [{ items: list, fillMm: 0, isLast: true, showFullHeader: true }];
}

/** Text lines of `chars` characters in a box `widthMm` wide at `pt` (average glyph ≈ 0.5 em; rounded up). */
function textLines(chars: number, widthMm: number, pt: number) {
  if (chars <= 0) return 0;
  const perLine = Math.max(10, Math.floor(widthMm / (ptToMm(pt) * 0.5)));
  return Math.max(1, Math.ceil(chars / perLine));
}

/**
 * Fix 57 — Trade: millimetres below the item rows.
 * Last page: column-total row, then [Words + Payment terms | totals rows] side by side, Bank box, signature box.
 * Other pages: the Continued row and the signature box.
 */
export function newCwFootMm(p: {
  itemFontPt: number;
  totalsFontPt: number;
  totalsRows: number;
  wordsChars: number;
  termsChars: number;
  bankLines: number;
  leftWidthMm?: number;
  /** Fix 104: the signature box is drawn on pages before the last (default true). */
  sigOnCont?: boolean;
  /** Fix 116: 1 = Trade, 2 / 3 / 4 = Trade Compact / Detail / Split (their feet are drawn differently). */
  variant?: number;
}) {
  const tr = totalsRowMm(p.totalsFontPt || 11);
  const line = ptToMm(p.totalsFontPt || 11) * 1.45;
  const width = p.leftWidthMm || 110;
  const caption = 6;
  const rows = Math.max(1, p.totalsRows);
  const words = p.wordsChars > 0 ? caption + textLines(p.wordsChars, width, p.totalsFontPt || 11) * line + 2 : 0;
  const terms = p.termsChars > 0 ? caption + textLines(p.termsChars, width, p.totalsFontPt || 11) * line + 2 : 0;
  // Words sit beside every row but Total, terms beside Total (Fix 57b); otherwise one box beside all rows.
  let foot = words && terms && rows >= 2
    ? Math.max(words, (rows - 1) * tr) + Math.max(terms, tr)
    : Math.max(words + terms, rows * tr);
  let bank = p.bankLines > 0 ? 3 + 8 + p.bankLines * 4.3 : 0;
  const variant = p.variant || 1;
  let variantAdj = 0;
  if (variant === 2) {
    // Fix 116, Trade Compact: words beside every totals row; terms are one line under the totals (bank ticked) or a small box where the bank box would be.
    foot = Math.max(words, rows * tr) + (p.termsChars > 0 && p.bankLines > 0 ? textLines(p.termsChars + 16, 180, p.totalsFontPt || 11) * line + 2.4 : 0);
    bank = p.bankLines > 0 ? 3 + 8 + p.bankLines * 4.3 : p.termsChars > 0 ? 3 + 8 + 4.3 * textLines(p.termsChars, 180, p.totalsFontPt || 11) : 0;
    variantAdj = p.bankLines > 0 || p.termsChars > 0 ? 0 : 3;
  } else if (variant === 3) {
    // Trade Detail: the words have their own full-width row; the terms and the bank details stand in the column beside the totals.
    const wordsRow = p.wordsChars > 0 ? caption + textLines(p.wordsChars, 180, p.totalsFontPt || 11) * line + 2 : 0;
    const stack = (p.termsChars > 0 ? caption + textLines(p.termsChars, width, p.totalsFontPt || 11) * line + 2 : 0) + (p.bankLines > 0 ? 10 + (p.bankLines + 1) * 4.3 : 0); // half-width column: the long account-name line wraps once
    foot = wordsRow + Math.max(rows * tr, stack);
    bank = 0;
    variantAdj = 3; // measured on the drawn sheet: keeps the last page inside the page for every tick combination
  } else if (variant === 4) {
    // Trade Split: words beside every totals row; terms and bank side by side in one row of boxes below.
    foot = Math.max(words, rows * tr);
    const boxLines = Math.max(p.bankLines > 0 ? p.bankLines : 0, p.termsChars > 0 ? textLines(p.termsChars, p.bankLines > 0 ? 90 : 180, p.totalsFontPt || 11) : 0);
    bank = p.bankLines > 0 || p.termsChars > 0 ? 3 + 8 + boxLines * 4.3 : 0;
    variantAdj = p.bankLines > 0 || p.termsChars > 0 ? 0 : 3;
  }
  // Signature box with its caption band (Fix 112: 38 mm, tall enough for the 24 mm stamp under the caption).
  const sign = 39;
  const colTotal = itemRowMm(p.itemFontPt || 11);
  // Above 11 pt the column headings (e.g. "VAT 5%") can wrap to two lines.
  const theadExtra = (p.itemFontPt || 11) > 11 ? ptToMm(p.itemFontPt) * 1.3 : 0;
  return {
    // Fix 104: measured last-page foot of Trade is 100 mm where this sum gave 112; 8 mm off keeps 4 mm to spare
    last: Math.round((colTotal + foot + bank + sign + theadExtra + 1 - 8 + variantAdj) * 10) / 10,
    cont: Math.round((tr + (p.sigOnCont === false ? 0 : sign) + theadExtra + 1) * 10) / 10,
  };
}

/**
 * Fix 59b — Trade: the totals block always starts under the first column after Description (Qty, or the
 * next visible column). It spans every column to its right, so changing the NET / VAT / GROSS widths
 * only moves the lines inside the table and never makes the totals narrower than the money columns
 * together. Words + Payment terms take the columns before it.
 */
export function newCwTotalsStart(p: {
  cols: string[];
  widths: Partial<Record<string, number>>;
  labels: string[];
  amountText: string;
  totalsFontPt: number;
  tableMm?: number;
}) {
  const table = p.tableMm || 186;
  const descAt = p.cols.indexOf("desc");
  const start = Math.min(Math.max(0, p.cols.length - 1), Math.max(1, descAt + 1));
  const ch = ptToMm(p.totalsFontPt || 11) * 0.55;
  const longest = Math.max(5, ...p.labels.map((l) => String(l || "").length));
  // Fix 59b: bold labels run ~10% wider than the plain estimate; +5 = gap before the amount and the currency mark.
  const needMm = (longest * 1.1 + String(p.amountText || "").length + 5) * ch + 6;
  const pct = (from: number) => p.cols.slice(from).reduce((sum, c) => sum + (Number(p.widths[c]) || 0), 0);
  const leftWidthMm = Math.max(40, ((pct(0) - pct(start)) / 100) * table - 4);
  return { start, leftWidthMm: Math.round(leftWidthMm * 10) / 10, needMm: Math.round(needMm * 10) / 10 };
}
