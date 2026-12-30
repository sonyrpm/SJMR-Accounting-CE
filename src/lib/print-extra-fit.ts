/**
 * Fix 485: the printed extra column (HS code, item code, Arabic name, remarks) auto-fits like the
 * number columns in fittedColumns. Width = max(heading in the active language, the longest cell),
 * with the same padding and min/max rules; leftover goes to Description. Long Arabic names or
 * remarks are capped and wrap.
 */
import { textEm } from "./fit-columns.ts";
import { EXTRA_COL_SOURCES, type ExtraColSource, type InvoiceLang, type InvoicePrintOpts } from "./invoice-theme.ts";

/** Widest the extra column may grow, as a percent of the table (long Arabic names / remarks wrap beyond this). */
export const EXTRA_FIT_MAX_PCT = 18;

export function extraCellText(
  it: { hsnCode?: string; nameAr?: string; code?: string },
  source?: ExtraColSource,
): string {
  if (source === "hs") return String(it.hsnCode || "").trim();
  if (source === "nameAr") return String(it.nameAr || "").trim();
  if (source === "code") return String(it.code || "").trim();
  return "";
}

export function extraHeadLabels(
  opts: Pick<InvoicePrintOpts, "extraColSource" | "headerLabels">,
): { en: string; ar: string } {
  const src = EXTRA_COL_SOURCES.find((x) => x.id === (opts.extraColSource || "blank"));
  const custom = opts.headerLabels?.extra;
  return {
    en: String(custom?.en || "").trim() || src?.en || "Remarks",
    ar: String(custom?.ar || "").trim() || src?.ar || "ملاحظات",
  };
}

/** Width of extra-column body text in em. Arabic letters use the same 0.55 em as headingEm. */
export function extraTextEm(text: string, bold = false): number {
  let em = 0;
  for (const ch of String(text || "")) {
    if (/[\u0600-\u06ff]/.test(ch)) em += 0.55;
    else if (ch === "/") em += 0.333;
    else em += textEm(ch);
  }
  return bold ? em * 1.05 : em;
}

/**
 * Heading width in the active language. In both-language mode the heading often wraps after the
 * slash (as Qty / Rate already do), so this is max("English /", Arabic), plus the table heading
 * letter-spacing, never the full one-line "English / Arabic" string.
 */
function headingLineEm(text: string): number {
  const t = String(text || "").trim();
  let em = 0;
  for (const ch of t) {
    if (/[\u0600-\u06ff]/.test(ch)) em += 0.55;
    else if (ch === "/") em += 0.333;
    else em += textEm(ch, true);
  }
  // .invoice-a4-table th uses letter-spacing: .04em
  return em + 0.04 * Math.max(0, t.length - 1);
}

export function extraHeadingEm(en: string, ar: string, lang: InvoiceLang, stack = false): number {
  if (lang === "en" || !ar || en === ar) return headingLineEm(en);
  if (lang === "ar") return headingLineEm(ar);
  if (stack) return Math.max(headingLineEm(en), headingLineEm(ar));
  // both-language headings wrap after the slash, like Qty / Rate, so use max("English /", Arabic)
  return Math.max(headingLineEm(`${en} /`), headingLineEm(ar));
}
