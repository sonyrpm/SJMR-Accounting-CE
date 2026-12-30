/**
 * India GST invoice layouts (gst-tally, gst-zoho, gst-sample1, gst-sample2): the pure part.
 * Layout ids, the tax summary by HSN / SAC and rate, combined or expanded tax rows, PAN from GSTIN,
 * the UPI id from the bank details, and the page split. The drawing lives in src/components/print/gst/.
 * Nothing here posts, saves or changes a number: it only arranges figures the document already holds.
 */
import { money } from "./money.ts";

export const GST_LAYOUT_IDS = ["gst-tally", "gst-zoho", "gst-sample1", "gst-sample2", "gst-professional"] as const;
export type GstLayoutId = (typeof GST_LAYOUT_IDS)[number];

export function isGstLayout(layout: unknown): layout is GstLayoutId {
  return GST_LAYOUT_IDS.includes(String(layout) as GstLayoutId);
}

/** One tax component of one invoice line, as stored in document_tax (rate = the component's own %, e.g. 9 for CGST 9%). */
export type GstTaxPart = { component: string; rate: number | null; taxable: number; amount: number };

export type GstSummaryLine = {
  description?: string;
  hsnCode?: string;
  amount: number;
  vatAmount: number;
  vatRate?: number | null;
  taxParts?: GstTaxPart[];
};

export type GstSummaryRow = {
  hsn: string;
  /** Total GST rate of the group (CGST 9 + SGST 9 = 18). */
  ratePct: number;
  taxable: number;
  /** Amount per component, in the order CGST, SGST, UTGST, IGST. */
  parts: { component: string; rate: number; amount: number }[];
  totalTax: number;
};

const COMPONENT_ORDER = ["CGST", "SGST", "UTGST", "IGST"];
const orderOf = (c: string) => {
  const i = COMPONENT_ORDER.indexOf(c);
  return i < 0 ? 99 : i;
};
const same = (a: number, b: number) => Math.abs(a - b) < 0.0001;

/** The rate of a line = the sum of its components' rates; a line without parts falls back to its own rate. */
export function lineGstRate(line: GstSummaryLine): number {
  if (line.taxParts?.length) {
    const seen = new Set<string>();
    let sum = 0;
    for (const p of line.taxParts) {
      if (seen.has(p.component)) continue;
      seen.add(p.component);
      sum += Number(p.rate || 0);
    }
    return Math.round(sum * 100) / 100;
  }
  return line.vatRate == null || !Number.isFinite(Number(line.vatRate)) ? 0 : Number(line.vatRate);
}

/**
 * Tax summary by HSN / SAC and rate (what the GST law asks for on a bill with several rates).
 * Every figure is a sum of the stored per-line component amounts, so the table adds up to the invoice's tax rows.
 */
export function summarizeGstTax(lines: GstSummaryLine[]): GstSummaryRow[] {
  const rows: GstSummaryRow[] = [];
  for (const line of lines) {
    const hsn = String(line.hsnCode || "").trim();
    const ratePct = lineGstRate(line);
    const taxable = line.taxParts?.length ? Number(line.taxParts[0].taxable) : Number(line.amount || 0);
    let row = rows.find((r) => r.hsn === hsn && same(r.ratePct, ratePct));
    if (!row) {
      row = { hsn, ratePct, taxable: 0, parts: [], totalTax: 0 };
      rows.push(row);
    }
    row.taxable = money(row.taxable + taxable);
    for (const p of line.taxParts || []) {
      let slot = row.parts.find((x) => x.component === p.component);
      if (!slot) {
        slot = { component: p.component, rate: Number(p.rate || 0), amount: 0 };
        row.parts.push(slot);
      }
      slot.amount = money(slot.amount + Number(p.amount || 0));
      row.totalTax = money(row.totalTax + Number(p.amount || 0));
    }
    if (!line.taxParts?.length && Number(line.vatAmount || 0)) row.totalTax = money(row.totalTax + Number(line.vatAmount));
  }
  for (const r of rows) r.parts.sort((a, b) => orderOf(a.component) - orderOf(b.component));
  return rows.sort((a, b) => (a.hsn || "~").localeCompare(b.hsn || "~") || a.ratePct - b.ratePct);
}

/** The components that appear anywhere in the summary, in print order (for the table's column heads). */
export function summaryComponents(rows: GstSummaryRow[]): string[] {
  const set = new Set<string>();
  for (const r of rows) for (const p of r.parts) set.add(p.component);
  return [...set].sort((a, b) => orderOf(a) - orderOf(b));
}

export type GstTaxDisplay = "expanded" | "combined";
export type TaxLine = { label: string; amount: number };

const RATE_IN_LABEL = /(\d+(?:\.\d+)?)\s*%/;

/**
 * Tax rows of the totals block. Expanded = the books' own rows (CGST 9%, SGST 9%). Combined = one row ("GST 18%").
 * Only the print changes: the books always keep the components on their own accounts.
 */
export function displayTaxLines(lines: TaxLine[] | undefined, mode: GstTaxDisplay): TaxLine[] {
  const list = (lines || []).filter((l) => Number.isFinite(Number(l.amount)));
  if (mode === "expanded" || list.length <= 1) return list.map((l) => ({ label: l.label, amount: Number(l.amount) }));
  const total = money(list.reduce((s, l) => s + Number(l.amount), 0));
  const rates = list.map((l) => RATE_IN_LABEL.exec(l.label)?.[1]);
  const label = rates.every(Boolean) ? `GST ${Math.round(rates.reduce((s, r) => s + Number(r), 0) * 100) / 100}%` : "GST";
  return [{ label, amount: total }];
}

/** Total tax of the invoice = the sum of its tax rows. */
export function totalTaxOf(lines: TaxLine[] | undefined): number {
  return money((lines || []).reduce((s, l) => s + Number(l.amount || 0), 0));
}

/** PAN is characters 3 to 12 of a GSTIN. A text that is not a 15-character GSTIN gives nothing. */
export function gstPan(gstin: string | null | undefined): string {
  const g = String(gstin || "").trim().toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(g) ? g.slice(2, 12) : "";
}

/** The UPI id from the saved bank details: a line like "UPI: shop@bank" (label UPI or UPI ID). */
export function upiFromBank(bankDetails: string | null | undefined): string {
  for (const raw of String(bankDetails || "").split(/\r?\n/)) {
    const m = /^\s*upi(?:\s*id)?\s*[:-]\s*([A-Za-z0-9._-]{2,}@[A-Za-z0-9.-]{2,})\s*$/i.exec(raw);
    if (m) return m[1];
  }
  return "";
}

/** Bank details without the UPI line (that one is printed beside the QR). */
export function bankLinesWithoutUpi(bankDetails: string | null | undefined): string[] {
  return String(bankDetails || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^upi(?:\s*id)?\s*[:-]/i.test(l));
}

/** The text a UPI app reads from the QR. The amount is the invoice total. */
export function upiPayUri(input: { upiId: string; payee: string; amount: number; note: string }): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "%20");
  const amount = Number(input.amount);
  return (
    `upi://pay?pa=${enc(input.upiId)}&pn=${enc(input.payee.slice(0, 40))}` +
    (Number.isFinite(amount) && amount > 0 ? `&am=${amount.toFixed(2)}` : "") +
    `&cu=INR&tn=${enc(input.note.slice(0, 40))}`
  );
}

/** Copy labels offered on the bill. */
export const GST_COPY_LABELS = ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER"] as const;

/** Cleans an option text: no control characters (a new line stays when `keepNewline`), at most `max` characters. */
export function gstText(value: unknown, max: number, keepNewline = false): string {
  let out = "";
  for (const ch of String(value ?? "")) {
    const code = ch.charCodeAt(0);
    if (code < 32 && !(keepNewline && code === 10)) continue;
    out += ch;
  }
  return out.slice(0, max);
}

// ---- Page split ----------------------------------------------------------------------------------------------

export type GstPageItem = { description?: string; extraDesc?: string };

/** Millimetres one item row takes: padding plus one line per wrapped text line. */
export function gstRowMm(item: GstPageItem, fontPt: number, charsPerLine: number, padMm = 1.8): number {
  const lineMm = fontPt * 0.3528 * 1.32;
  const wrap = (text: string) => Math.max(1, Math.ceil(String(text || "").length / Math.max(8, charsPerLine)));
  // Fix 104: the extra description line is set smaller (measured 3.4 mm at 9 pt against 4.2 mm for the item line)
  const extraMm = lineMm * 0.82;
  // Fix 943: typed line breaks are printed, so each typed line takes at least one row of text
  const extraText = String(item.extraDesc || "").trim();
  const extra = extraText ? extraText.split("\n").reduce((sum, line) => sum + wrap(line), 0) * extraMm : 0;
  return padMm + wrap(item.description || "") * lineMm + extra;
}

export type GstPlan<T> = { items: T[]; isLast: boolean; startNo: number };

/** The last page keeps at least this many item rows beside the totals, so the totals never stand with one lonely row. */
export const MIN_LAST_ROWS = 3;

/**
 * Splits the items over pages (Fix 104).
 * `midMm` = item space on a page that is not the last, `lastMm` = item space left on the last page after totals, words, tax
 * summary and signatures. `maxRows` (optional) = most item rows on one page. `broughtMm` = height of the "Brought forward" row
 * that every page after the first carries when the invoice carries totals forward.
 *  1. Items that fit on one page, with the totals, stay on one page.
 *  2. Otherwise every page is filled to the bottom before the next one starts.
 *  3. The last page must fit the totals block; when the rows left over do not, only the fewest rows needed (never fewer than
 *     MIN_LAST_ROWS when there are that many) move to the last page, so earlier pages stay full.
 */
export function paginateGst<T extends GstPageItem>(
  items: T[],
  o: { midMm: number; lastMm: number; fontPt: number; charsPerLine: number; padMm?: number; maxRows?: number; broughtMm?: number; minLastRows?: number },
): GstPlan<T>[] {
  const heights = items.map((it) => gstRowMm(it, o.fontPt, o.charsPerLine, o.padMm));
  const cap = o.maxRows && o.maxRows > 0 ? o.maxRows : Infinity;
  const minLast = o.minLastRows && o.minLastRows > 0 ? Math.round(o.minLastRows) : MIN_LAST_ROWS;
  const bf = Math.max(0, o.broughtMm || 0);
  const sum = (idx: number[]) => idx.reduce((n, i) => n + heights[i], 0);
  const all = items.map((_, i) => i);
  let pages: number[][];
  if (all.length <= cap && sum(all) <= o.lastMm) {
    pages = [all];
  } else {
    pages = [];
    let cur: number[] = [];
    let used = 0;
    const room = () => o.midMm - (pages.length > 0 ? bf : 0);
    all.forEach((i) => {
      if (cur.length && (used + heights[i] > room() || cur.length >= cap)) {
        pages.push(cur);
        cur = [];
        used = 0;
      }
      cur.push(i);
      used += heights[i];
    });
    pages.push(cur);
    // The last page carries the totals: its rows must fit lastMm (less the brought-forward row) and its row cap.
    const lastRoom = () => o.lastMm - (pages.length > 1 ? bf : 0);
    let last = pages[pages.length - 1];
    if (sum(last) > lastRoom() || last.length > cap) {
      // move the fewest rows to a new last page: at least MIN_LAST_ROWS (or what there is), as many as it takes to fit
      let k = Math.min(minLast, last.length - 1);
      k = Math.max(1, k);
      let tail = last.slice(last.length - k);
      while (tail.length > 1 && sum(tail) > o.lastMm - bf) tail = tail.slice(1);
      pages[pages.length - 1] = last.slice(0, last.length - tail.length);
      pages.push(tail);
      if (!pages[pages.length - 2].length) pages.splice(pages.length - 2, 1);
    } else if (last.length < minLast && pages.length > 1) {
      // do not leave one or two rows alone on the last page: take rows from the end of the page before
      const prev = pages[pages.length - 2];
      while (last.length < minLast && prev.length > 1) {
        const row = prev[prev.length - 1];
        if (sum([row, ...last]) > lastRoom() || last.length + 1 > cap) break;
        prev.pop();
        last = [row, ...last];
      }
      pages[pages.length - 1] = last;
    }
  }
  let startNo = 0;
  return pages.map((idx, index) => {
    const plan = { items: idx.map((i) => items[i]), isLast: index === pages.length - 1, startNo };
    startNo += idx.length;
    return plan;
  });
}
