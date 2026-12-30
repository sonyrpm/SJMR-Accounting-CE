/**
 * Fix 940: the printed heights of the two modern sheets (Modern Lines, Modern Number), for the page plan. Worked out from the
 * texts, the chosen sizes and the widths the styles use (src/styles.css, "the modern sheets"), so long names, long addresses
 * and large text move rows to the next page instead of running off this one. All heights are millimetres.
 */
import { textEm } from "./fit-columns.ts";
import type { InvoiceLang, InvoiceTextSize } from "./invoice-theme.ts";

const PX = 25.4 / 96;
const PT = 25.4 / 72;
/** The font sizes (px) behind the text, company and title sizes of Invoice Design. */
const META: Record<InvoiceTextSize, number> = { vsmall: 7.5, small: 10, medium: 11, large: 12, xlarge: 13 };
const BILL: Record<InvoiceTextSize, number> = { vsmall: 9, small: 12, medium: 13, large: 14, xlarge: 16 };
const COMPANY: Record<InvoiceTextSize, [number, number]> = { vsmall: [10, 10], small: [12, 11], medium: [14, 13], large: [18, 16], xlarge: [20, 18] };
const TITLE: Record<InvoiceTextSize, [number, number]> = { vsmall: [12, 11], small: [16, 14], medium: [18, 16], large: [20, 17], xlarge: [22, 19] };

/** Width of a text in em; an Arabic letter counts about half an em (joined letters), as in the column fit. */
function em(text: string, bold = false): number {
  const arabic = (text.match(/[\u0600-\u06ff]/g) || []).length;
  return textEm(text.replace(/[\u0600-\u06ff]/g, ""), bold) + arabic * 0.5;
}

/** Printed lines of a text in a box: the letters' own widths, a little more for other fonts and words that do not break exactly at the edge. */
export function textLines(text: string, widthMm: number, px: number, bold = false): number {
  const t = String(text || "").trim();
  return t ? Math.max(1, Math.ceil((em(t, bold) * px * PX * 1.12) / Math.max(5, widthMm))) : 0;
}

export type ModernHead = {
  sheet: "lines" | "number";
  lang: InvoiceLang;
  size: InvoiceTextSize;
  companySize: InvoiceTextSize;
  titleSize: InvoiceTextSize;
  /** Usable width of the page (188 mm less the side margins). */
  widthMm: number;
  logo: boolean;
  company: string;
  companyAr: string;
  title: string;
  /** Address, phone, e-mail, tax number. */
  contacts: string[];
  customer: string;
  customerMeta: string[];
  /** A credit note's "Original invoice / Invoice date / Reason" under the customer: rows (0 = none) and the reason. */
  correctionRows: number;
  reason: string;
  /** The values of the details list in print order; the first one is the document number. */
  refs: string[];
  /** How many of the last details take a whole row (credit note). */
  wideRefs: number;
  totalTop: boolean;
  headerFontPt: number;
  /** Heading override: its padding in px (null = the sheet's own heading). */
  headerPadPx: number | null;
};

const both = (lang: InvoiceLang) => lang === "both";
const labelMm = (meta: number) => meta * PX * 1.35;

/** From the top margin of the page to the first item row. */
export function modernHeadMm(p: ModernHead): number {
  const lines = p.sheet === "lines";
  const meta = META[p.size], bill = BILL[p.size], [co, coAr] = COMPANY[p.companySize], [ti, tiAr] = TITLE[p.titleSize];
  const label = labelMm(meta), small = meta * 1.08, smallMm = small * PX * 1.5;
  const titlePx = lines ? ti * 1.66 : ti * 0.82;
  const logoMm = p.logo ? (lines ? 20 : 16) : 0;
  const brandMm = Math.max(30, p.widthMm - (p.logo ? logoMm + 4.5 : 0) - 6 - em(p.title) * titlePx * PX * 1.06);
  let brand = textLines(p.company, brandMm, co, true) * co * PX * 1.25;
  if (p.companyAr && p.lang !== "en") brand += textLines(p.companyAr, brandMm, coAr) * coAr * PX * 1.35 + 1.1;
  if (lines) for (const c of p.contacts) brand += textLines(c, brandMm, small) * smallMm;
  const title = (p.lang === "ar" ? 0 : titlePx * PX * 1.2) + (p.lang === "en" ? 0 : tiAr * (lines ? 1.1 : 0.9) * PX * 1.35);
  let h = Math.max(logoMm, brand, title) + (lines ? 9 : 8);

  const refsMm = lines ? (p.totalTop ? 66 : 70) : 100;
  const billMm = p.widthMm - refsMm - (lines ? (p.totalTop ? 46 + 14 : 7) : 5);
  let left = label + 1.1 + textLines(p.customer, billMm, bill * 1.33, true) * bill * 1.33 * PX * 1.25;
  for (const m of p.customerMeta) left += textLines(m, billMm, small) * smallMm;
  if (p.correctionRows > 0) {
    const cell = 8 * PX * 1.35 + 2 * PX;
    left += 14 * PX + p.correctionRows * (cell + meta * PX * 1.35 + 6 * PX) + (textLines(p.reason, billMm, meta, true) - 1) * meta * PX * 1.35 + (both(p.lang) ? cell : 0);
  }
  let right = 0;
  if (lines) {
    const valueMm = refsMm - 4 - (both(p.lang) ? 32 : 24);
    for (const v of p.refs) right += Math.max(label, Math.max(1, textLines(v, valueMm, bill, true)) * bill * PX * 1.2) + 1.1;
    if (p.totalTop) right = Math.max(right, label + 19 * PT * 1.25);
    h += 4.9 + Math.max(left, right) + 6;
  } else {
    h += label + 27 * PT * 1.2 + 5;
    const rest = p.refs.slice(1), wide = Math.min(p.wideRefs, rest.length), pairs = rest.slice(0, rest.length - wide);
    const cell = (v: string, w: number) => 2.9 + label + Math.max(1, textLines(v, w, bill, true)) * bill * PX * 1.2;
    for (let i = 0; i < pairs.length; i += 2) right += Math.max(cell(pairs[i], 47), pairs[i + 1] === undefined ? 0 : cell(pairs[i + 1], 47)) + 3;
    for (const v of rest.slice(rest.length - wide)) right += cell(v, 100) + 3;
    h += Math.max(left + 2.9, right - 3) + 7;
  }
  // the heading row of the table
  const th = p.headerFontPt * PT;
  const rowLines = both(p.lang) ? 2.5 : 1.25;
  h += p.headerPadPx == null ? th * rowLines + 8 * PX + 0.4 : th * (both(p.lang) ? 5 : 1.8) + 2 * p.headerPadPx * PX + 0.4;
  return Math.round((h + 1.5) * 10) / 10; // a little room: printers and fonts differ
}

export type ModernFoot = {
  sheet: "lines" | "number";
  size: InvoiceTextSize;
  widthMm: number;
  itemFontPt: number;
  totalsFontPt: number;
  hideMoney: boolean;
  totalsRows: number;
  bankLines: number;
  words: string;
  terms: string;
  signBoxes: number;
  /** Height of one signature box. */
  signMm: number;
  sigOnCont: boolean;
  /** The "Total" row under the items of a delivery note. */
  colTotal: boolean;
  contacts: string[];
};

/** From the last item row to the bottom margin of the page. */
export function modernFootMm(p: ModernFoot): { last: number; cont: number } {
  const meta = META[p.size], label = labelMm(meta), item = p.itemFontPt * PT;
  const row = item * 1.5 + 8 * PX;
  const rows = Math.ceil(p.signBoxes / 2);
  const sign = rows ? 4 + rows * p.signMm + (rows - 1) * 10 : 0;
  let contact = 0;
  if (p.sheet === "number" && p.contacts.length) {
    const widths = p.contacts.map((c) => em(c) * meta * PX * 1.1 + 4);
    let used = 0, n = 1;
    for (const w of widths) { if (used && used + w > p.widthMm + 4) { n += 1; used = 0; } used += Math.min(w, p.widthMm); }
    contact = 6.3 + (n + widths.filter((w) => w > p.widthMm).length) * meta * PX * 1.5;
  }
  let last = p.colTotal ? item * 1.5 + 10 * PX + 0.4 : 0;
  if (!p.hideMoney) {
    const grand = p.totalsFontPt * 1.16 * PT * 1.5 + 1.6 + 8 * PX + 0.5;
    const totals = Math.max(0, p.totalsRows - 1) * row + grand;
    const bank = p.bankLines ? 3 + label + p.bankLines * meta * 1.1 * PX * 1.4 + 2 : 0;
    last += Math.max(totals, bank) + 1;
    if (p.words) last += 3 + 3.2 + label + textLines(p.words, p.widthMm, (p.totalsFontPt * 96) / 72, true) * p.totalsFontPt * PT * 1.45;
    if (p.terms) last += 3.2 + label + textLines(p.terms, p.widthMm, (p.itemFontPt * 96) / 72) * item * 1.5;
  }
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return { last: r1(last + sign + contact), cont: r1(row + 2 + (p.sigOnCont ? sign : 0) + contact) };
}

/** An item row's weight for the page plan, so the planned height is the drawn one (line height 1.5, 10 px padding, one line under the row). */
export function modernLineWeight(it: { description?: string; extraDesc?: string }, below: boolean, extraLines: string[], descMm: number, itemFontPt: number): number {
  const px = (itemFontPt * 96) / 72, wrap = (t: string) => Math.max(1, textLines(t, descMm, px));
  const name = String(it.description || "");
  const lines = !extraLines.length ? wrap(name)
    : below ? wrap(name) + extraLines.reduce((n, l) => n + wrap(l), 0)
      : wrap(`${name} (${extraLines[0]})`) + extraLines.slice(1).reduce((n, l) => n + wrap(l), 0);
  return Math.max(1, lines * 1.0715);
}
