// Fix 439: page extras for every invoice layout (UAE and India GST). Three switches, each off by default; with all three off
// nothing on the printed page changes:
//   fonts   = font family for headings, for the body text and for the figures (from a fixed list of common fonts)
//   footer  = one line at the bottom of every page: own text and / or "Page x of y"
//   margins = extra blank space left / right / top / bottom of every page, and "letterhead paper" (the logo and the company
//             block print blank, so the pre-printed paper shows through)
// The page plan (rows per page) counts the extra space, so nothing is pushed off the page.

export type PrintFontId = "" | "arial" | "helvetica" | "verdana" | "tahoma" | "calibri" | "georgia" | "times" | "garamond" | "courier" | "consolas";

export const PRINT_FONTS: { id: PrintFontId; label: string; css: string }[] = [
  { id: "", label: "Standard", css: "" },
  { id: "arial", label: "Arial", css: 'Arial, "Noto Sans", Helvetica, sans-serif' },
  { id: "helvetica", label: "Helvetica", css: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { id: "verdana", label: "Verdana", css: "Verdana, Geneva, Arial, sans-serif" },
  { id: "tahoma", label: "Tahoma", css: "Tahoma, Verdana, Arial, sans-serif" },
  { id: "calibri", label: "Calibri", css: 'Calibri, Carlito, "Segoe UI", Arial, sans-serif' },
  { id: "georgia", label: "Georgia", css: 'Georgia, "Times New Roman", serif' },
  { id: "times", label: "Times New Roman", css: '"Times New Roman", Times, "Liberation Serif", serif' },
  { id: "garamond", label: "Garamond", css: 'Garamond, "EB Garamond", Georgia, serif' },
  { id: "courier", label: "Courier New", css: '"Courier New", Courier, "Liberation Mono", monospace' },
  { id: "consolas", label: "Consolas", css: 'Consolas, "Courier New", monospace' },
];

/** Fonts that set wider than Arial: the page plan counts more wrapped lines for them. */
const WIDE_FONTS: Partial<Record<PrintFontId, number>> = { verdana: 1.2, tahoma: 1.08, courier: 1.4, consolas: 1.35, georgia: 1.08, calibri: 1, garamond: 1 };

export type PageExtras = {
  fonts: boolean;
  fontHead: PrintFontId;
  fontBody: PrintFontId;
  fontNum: PrintFontId;
  footer: boolean;
  footerText: string;
  pageNo: boolean;
  margins: boolean;
  topMm: number;
  bottomMm: number;
  leftMm: number;
  rightMm: number;
  letterhead: boolean;
};

export const PAGE_EXTRAS_OFF: PageExtras = {
  fonts: false,
  fontHead: "",
  fontBody: "",
  fontNum: "",
  footer: false,
  footerText: "",
  pageNo: true,
  margins: false,
  topMm: 0,
  bottomMm: 0,
  leftMm: 0,
  rightMm: 0,
  letterhead: false,
};

/** Side margins stop at 12 mm each: more would leave the narrowest Description (India Professional) too little room. */
export const MARGIN_LIMITS = { top: 60, bottom: 40, side: 12 } as const;
export const FOOTER_TEXT_MAX = 120;
/** Millimetres the footer line takes at the bottom of the page (its own line, above the paper edge). */
export const FOOTER_MM = 5;

function fontId(v: unknown): PrintFontId {
  const s = String(v ?? "");
  return PRINT_FONTS.some((f) => f.id === s) ? (s as PrintFontId) : "";
}

function mm(v: unknown, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(Math.min(max, n) * 2) / 2;
}

function cleanText(v: unknown, max: number): string {
  let out = "";
  for (const ch of String(v ?? "")) {
    if (ch.charCodeAt(0) < 32) continue;
    out += ch;
  }
  return out.trim().slice(0, max);
}

export function parsePageExtras(raw: unknown): PageExtras {
  if (!raw || typeof raw !== "object") return { ...PAGE_EXTRAS_OFF };
  const r = raw as Record<string, unknown>;
  return {
    fonts: r.fonts === true,
    fontHead: fontId(r.fontHead),
    fontBody: fontId(r.fontBody),
    fontNum: fontId(r.fontNum),
    footer: r.footer === true,
    footerText: cleanText(r.footerText, FOOTER_TEXT_MAX),
    pageNo: r.pageNo !== false,
    margins: r.margins === true,
    topMm: mm(r.topMm, MARGIN_LIMITS.top),
    bottomMm: mm(r.bottomMm, MARGIN_LIMITS.bottom),
    leftMm: mm(r.leftMm, MARGIN_LIMITS.side),
    rightMm: mm(r.rightMm, MARGIN_LIMITS.side),
    letterhead: r.letterhead === true,
  };
}

/** True when nothing on the page changes (all switches off, or switched on with nothing chosen). */
export function pageExtrasIdle(x: PageExtras): boolean {
  return !fontsActive(x) && !footerActive(x) && !marginsActive(x);
}

export function fontsActive(x: PageExtras): boolean {
  return x.fonts && Boolean(x.fontHead || x.fontBody || x.fontNum);
}
export function footerActive(x: PageExtras): boolean {
  return x.footer && Boolean(x.footerText || x.pageNo);
}
export function marginsActive(x: PageExtras): boolean {
  return x.margins && Boolean(x.topMm || x.bottomMm || x.leftMm || x.rightMm || x.letterhead);
}

const fontCss = (id: PrintFontId) => PRINT_FONTS.find((f) => f.id === id)?.css || "";

/** Classes and CSS variables for the page box (`.invoice-a4.invoice-page`). */
export function pageExtrasAttrs(x: PageExtras): { className: string; style: Record<string, string> } {
  const cls: string[] = [];
  const style: Record<string, string> = {};
  if (fontsActive(x)) {
    if (x.fontBody) {
      cls.push("px-font-body");
      style["--px-font-body"] = fontCss(x.fontBody);
    }
    if (x.fontHead) {
      cls.push("px-font-head");
      style["--px-font-head"] = fontCss(x.fontHead);
    }
    if (x.fontNum) {
      cls.push("px-font-num");
      style["--px-font-num"] = fontCss(x.fontNum);
    }
  }
  if (marginsActive(x)) {
    cls.push("px-margins");
    style["--px-left"] = `${x.leftMm}mm`;
    style["--px-right"] = `${x.rightMm}mm`;
    style["--px-top"] = `${x.topMm}mm`;
    style["--px-bottom"] = `${x.bottomMm}mm`;
    if (x.letterhead) cls.push("px-letterhead");
  }
  if (footerActive(x)) {
    cls.push("px-footer-on");
    style["--px-footer"] = `${FOOTER_MM}mm`;
  }
  return { className: cls.length ? ` ${cls.join(" ")}` : "", style };
}

/** Millimetres taken from the top of the item space on every page (extra top margin). */
export function pageExtrasTopMm(x: PageExtras): number {
  return marginsActive(x) ? x.topMm : 0;
}

/** Millimetres taken from the bottom of the item space on every page (bottom margin + footer line). */
export function pageExtrasBottomMm(x: PageExtras): number {
  return (marginsActive(x) ? x.bottomMm : 0) + (footerActive(x) ? FOOTER_MM : 0);
}

/** Millimetres the item table loses in width (left + right margin). The column widths are worked out for the narrower table. */
export function pageExtrasSideMm(x: PageExtras): number {
  return marginsActive(x) ? x.leftMm + x.rightMm : 0;
}

/** How much wider the figures print in the chosen font (the Figures font, else the body font) than in Arial (1 = the same). */
export function pageExtrasFigureScale(x: PageExtras): number {
  if (!fontsActive(x)) return 1;
  return WIDE_FONTS[x.fontNum || x.fontBody] || 1;
}

/** A wider body font fits fewer letters on a Description line: the page plan counts the extra lines (1 = no change). */
export function pageExtrasFontFactor(x: PageExtras): number {
  if (!fontsActive(x) || !x.fontBody) return 1;
  return Math.round((1 / (WIDE_FONTS[x.fontBody] || 1)) * 1000) / 1000;
}

/**
 * GST layouts set their columns in millimetres. With side margins the Description column gives up the width; when it cannot
 * (it would fall below 15 mm) every column is scaled down so the table still fits the narrower page.
 */
export function narrowColumnsMm(mm: number[], descIndex: number, sideMm: number): number[] {
  if (!(sideMm > 0)) return mm;
  const total = mm.reduce((a, b) => a + b, 0);
  const out = mm.slice();
  if (out[descIndex] - sideMm >= 15) {
    out[descIndex] = Math.round((out[descIndex] - sideMm) * 100) / 100;
    return out;
  }
  const scale = (total - sideMm) / total;
  return out.map((w) => Math.round(w * scale * 100) / 100);
}

/** The text of the footer line on one page. */
export function footerLine(x: PageExtras, page: number, count: number): string {
  if (!footerActive(x)) return "";
  const parts = [x.footerText, x.pageNo ? `Page ${page} of ${count}` : ""].filter(Boolean);
  return parts.join("   ·   ");
}
