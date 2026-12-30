/**
 * Fix 311 for the India GST layouts: their item columns are set in millimetres. With "Widen number columns to fit big amounts"
 * on, a figure column grows only when its longest figure does not fit, and Description (column 1) gives up that width.
 * The base widths below are the layouts' own (the component files keep the same numbers; a test pins them equal).
 */
import { fitColumnMm, headingEm, textEm } from "./fit-columns.ts";

export const GST_COL_MM = {
  "gst-tally": [11, 68, 22, 22, 22, 10, 33],
  "gst-sample1": [12, 74, 22, 20, 22, 14, 24],
  "gst-sample2": [12, 74, 22, 20, 22, 14, 24],
  "gst-zoho": [9, 76, 22, 22, 23, 14, 22],
  "gst-professional": [8, 46, 18, 18, 20, 24, 14, 20, 20],
} as const;

/** Fix 313: the column headings each GST layout prints (one line, no wrapping) and their font size in pt. */
export const GST_HEADINGS: Record<keyof typeof GST_COL_MM, { pt: number; upper: boolean; texts: string[] }> = {
  "gst-tally": { pt: 8.5, upper: false, texts: ["Sl No.", "Description of Goods", "HSN/SAC", "Quantity", "Rate", "per", "Amount"] },
  "gst-sample1": { pt: 8.5, upper: false, texts: ["Sr. No.", "Name of Product / Service", "HSN / SAC", "Qty", "Rate", "GST %", "Total"] },
  "gst-sample2": { pt: 8.5, upper: false, texts: ["Sr. No.", "Name of Product / Service", "HSN / SAC", "Qty", "Rate", "GST %", "Total"] },
  "gst-zoho": { pt: 8.5, upper: true, texts: ["#", "Item & description", "HSN / SAC", "Qty", "Rate", "GST", "Amount"] },
  "gst-professional": { pt: 7.4, upper: true, texts: ["#", "Description", "HSN / SAC", "Qty", "Rate", "Taxable value", "GST %", "GST amount", "Total"] },
};

/** The GST item cells' own padding (gst-sheet.css: 1.6 mm each side). */
export const GST_CELL_PAD_MM = 1.6;

export type GstFitLine = { quantity: number; unit?: string | null; unitPrice: number; amount: number; taxable: number; tax: number; lineTotal: number };

export type GstFitInput = {
  layout: keyof typeof GST_COL_MM;
  items: GstFitLine[];
  fmt: (n: number) => string;
  sumQty: number;
  sumTaxable: number;
  total: number;
  discount: number;
  roundOff: number;
  taxAmounts: number[];
  /** Width of the currency mark in front of totals inside the table (tally, sample), in em; 0 = none. */
  markEm: number;
  /** Fix 314: width of the mark in front of item-row amounts (Settings > Currency shows it on detail rows), in em; 0 = none. */
  detailMarkEm?: number;
  fontPt: number;
  gapPt?: number | null;
  /** Fix 439: the figures print in a wider font (1 = the layout's own). */
  emScale?: number;
};

const qtyText = (it: GstFitLine) => `${it.quantity}${it.unit ? ` ${it.unit}` : ""}`;

/** The texts each column prints (item rows and, for tally / sample, the total rows inside the table). Index = column. */
function columnTexts(p: GstFitInput): Array<Array<{ t: string; bold?: boolean; extraEm?: number }>> {
  const cols: Array<Array<{ t: string; bold?: boolean; extraEm?: number }>> = GST_COL_MM[p.layout].map(() => []);
  const put = (i: number, t: string, bold = false, extraEm = 0) => cols[i].push({ t, bold, extraEm });
  const dm = p.detailMarkEm || 0;
  const money = (i: number, t: string, bold = false) => put(i, t, bold, dm);
  for (const it of p.items) {
    if (p.layout === "gst-tally") {
      put(3, qtyText(it), true);
      money(4, p.fmt(it.unitPrice));
      money(6, p.fmt(it.amount), true);
    } else if (p.layout === "gst-professional") {
      put(3, qtyText(it));
      money(4, p.fmt(it.unitPrice));
      money(5, p.fmt(it.taxable));
      money(7, p.fmt(it.tax));
      money(8, p.fmt(it.lineTotal), true);
    } else {
      // sample1 / sample2 / zoho: qty, rate, amount
      put(3, qtyText(it));
      money(4, p.fmt(it.unitPrice));
      money(6, p.fmt(it.amount));
    }
  }
  const tm = p.markEm > 0 ? p.markEm + 0.3 : 0;
  if (p.layout === "gst-tally") {
    put(3, String(p.sumQty), true);
    if (p.discount) put(6, `(-)${p.fmt(p.discount)}`, true, tm);
    for (const a of p.taxAmounts) put(6, p.fmt(a), true, tm);
    if (Math.abs(p.roundOff) > 0.005) put(6, p.fmt(p.roundOff), true, tm);
    put(6, p.fmt(p.total), true, tm);
  } else if (p.layout === "gst-sample1" || p.layout === "gst-sample2") {
    put(3, String(p.sumQty), true);
    put(6, p.fmt(p.sumTaxable), true, tm);
  }
  return cols;
}

/** null = keep the layout's own columns. Otherwise the new millimetres and how much narrower Description became. */
export function gstFittedColumns(p: GstFitInput): { mm: number[]; descFactor: number; gapPt: number | null } | null {
  const base = GST_COL_MM[p.layout].slice() as number[];
  const texts = columnTexts(p);
  const needEm = texts.map((list, i) => (i === 1 || !list.length ? undefined : Math.max(...list.map((x) => textEm(x.t, x.bold) * (p.emScale || 1) + (x.extraEm || 0)))));
  // Fix 313: every figure column = its biggest figure + the space, never narrower than its heading (heading em scaled to the body font).
  const head = GST_HEADINGS[p.layout];
  const headEm = head.texts.map((t) => headingEm(head.upper ? t.toUpperCase() : t) * (head.pt / Math.max(1, p.fontPt)));
  const fit = fitColumnMm({ mm: base, descIndex: 1, needEm, fontPt: p.fontPt, gapPt: p.gapPt, padMm: GST_CELL_PAD_MM, headEm });
  return fit.changed ? { mm: fit.mm, descFactor: fit.descFactor, gapPt: fit.gapPt } : null;
}

/** Positions of the vertical column lines (millimetres from the left), as the layouts draw them. */
export function columnLines(mm: number[]): number[] {
  return mm.reduce<number[]>((acc, w) => [...acc, Math.round(((acc[acc.length - 1] || 0) + w) * 100) / 100], []).slice(0, -1);
}
