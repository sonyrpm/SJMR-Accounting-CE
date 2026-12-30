export const CHEQUE_PRINT_EVENT = "sjmr-cheque-print";

export const CROSSING_OPTIONS = [
  "A/C Payee Only",
  "Cross A/C Payee + Or Bearer",
  "Cross A/C Payee + Not Negotiable + Or Bearer",
  "Cross A/C Payee + Not Negotiable",
  "Cross A/C Payee",
  "Cross Only",
  "No Crossing",
] as const;

export const DATE_FORMATS = ["DD/MM/YYYY", "DD-MM-YYYY", "YYYY-MM-DD", "DD MMM YYYY"] as const;
export const CHEQUE_FONTS = ["Noto Sans", "Noto Naskh Arabic"] as const;
export const FIELD_KEYS = ["date", "payee", "amount", "words", "memo", "crossing"] as const;
export const PAPER_SOURCES = [
  "Auto",
  "Manual Feed",
  "Multi-Purpose Tray",
  "Tray 1",
  "Tray 2",
  "Bypass Tray",
] as const;
export const PRINT_START_SIDES = [
  { id: "amount", label: "Amount / Signature side first" },
  { id: "crossing", label: "Crossing side first" },
] as const;

export type ChequeFieldKey = (typeof FIELD_KEYS)[number];
export type ChequeWordsStyle = "UK" | "US";
export type ChequeOrientation = "landscape" | "portrait";
export type ChequeCrossingKind = "none" | "diagonal" | "lines";
export type ChequeWordsFit = "wrap" | "shrink";
export type ChequePrinterPaper = "leaf" | "a4-portrait" | "a4-landscape";
export type ChequePageUnit = "mm" | "in";
export type ChequePrintStartSide = "amount" | "crossing";


export type ChequeFieldPos = {
  x: number;
  y: number;
  w: number;
  font: string;
  size: number;
};

export type ChequeFields = Record<ChequeFieldKey, ChequeFieldPos>;

export type ChequeTemplate = {
  id: string;
  name: string;
  bankAccountCode: string;
  orientation: ChequeOrientation;
  feedOrientation: ChequeOrientation;
  printerPaper: ChequePrinterPaper;
  pageUnit: ChequePageUnit;
  paperSource: string;
  printStartSide: ChequePrintStartSide;
  pageWidthMm: number;
  pageHeightMm: number;
  shiftRightMm: number;
  shiftDownMm: number;
  widthExtendMm: number;
  fields: ChequeFields;
  payeePrefix: string;
  payeeSuffix: string;
  payeeWrap: boolean;
  amountPrefix: string;
  amountSuffix: string;
  amountNoTrailingZeros: boolean;
  wordsPrefix: string;
  wordsSuffix: string;
  wordsCaps: boolean;
  wordsWrapMm: number;
  wordsFit: ChequeWordsFit;
  wordsLineHeight: number;
  crossing: string;
  wordsStyle: ChequeWordsStyle;
  dateFormat: string;
  payeeRtl: boolean;
  fontFamily: string;
};

export type ChequePrintValues = {
  date: string;
  payee: string;
  amount: number;
  memo: string;
  chequeNo?: string;
};

export const SAMPLE_CHEQUE: ChequePrintValues = {
  date: "2026-09-21",
  payee: "Test Vendor LLC",
  amount: 3434.44,
  memo: "",
  chequeNo: "000000",
};

export const SAMPLE_CHEQUE_LONG: ChequePrintValues = {
  date: "2026-09-21",
  payee: "Test Vendor LLC",
  amount: 1234567,
  memo: "",
  chequeNo: "000000",
};

export type ChequePrintDetail = {
  paymentId?: string;
  templateId?: string;
  template?: ChequeTemplate;
  sample?: boolean;
  standalone?: boolean;
  values?: ChequePrintValues;
};

export function openChequePrint(detail: ChequePrintDetail) {
  if (typeof window === "undefined") return;
  if (!detail.paymentId && !detail.sample && !detail.standalone) return;
  window.dispatchEvent(new CustomEvent<ChequePrintDetail>(CHEQUE_PRINT_EVENT, { detail }));
}

/** Always give Test print a named leaf so the overlay can draw before the books reply. */
export function sampleChequeDetail(template: ChequeTemplate, values: ChequePrintValues = SAMPLE_CHEQUE): ChequePrintDetail {
  const row: ChequeTemplate = {
    ...template,
    id: template.id || "preview",
    name: template.name || "New cheque template",
  };
  return { sample: true, templateId: row.id, template: row, values: values || SAMPLE_CHEQUE };
}

export function mergeChequeTemplates(list: ChequeTemplate[], extra?: ChequeTemplate | null): ChequeTemplate[] {
  if (!extra) return list;
  const row = { ...extra, id: extra.id || "preview" };
  return [row, ...list.filter((t) => t.id && t.id !== row.id)];
}

export const STANDARD_CROSSING_MM = 32;

/** Compact ADCB-style stamp — same size on every template; only the phrase changes. */
export function standardCrossingField(font = "Noto Sans"): ChequeFieldPos {
  return { x: 4, y: 8, w: STANDARD_CROSSING_MM, font, size: 7.5 };
}

/** Clamp stored/legacy stamp sizes to the same compact ADCB crossing. */
export function crossingStampMm(field: Pick<ChequeFieldPos, "w" | "size">): { w: number; size: number } {
  const rawW = Number(field.w);
  const rawSize = Number(field.size);
  const w = Number.isFinite(rawW) && rawW > 0 && rawW < 50 ? rawW : STANDARD_CROSSING_MM;
  const size = Number.isFinite(rawSize) && rawSize >= 6 && rawSize < 10 ? rawSize : 7.5;
  return {
    w: Math.max(18, Math.min(48, w)),
    size: Math.max(6, Math.min(11, size)),
  };
}

export function defaultChequeFields(font = "Noto Sans"): ChequeFields {
  return {
    date: { x: 131, y: 12, w: 34, font, size: 17 },
    payee: { x: 20, y: 30, w: 124, font, size: 16 },
    amount: { x: 109, y: 47, w: 58, font, size: 17 },
    words: { x: 12, y: 37, w: 144, font, size: 17 },
    memo: { x: 22, y: 68, w: 90, font, size: 8 },
    crossing: { x: -13, y: 16, w: 48, font, size: 9.5 },
  };
}

/** ADCB current-account leaf — same calibrated positions as a new template. */
export function adcbChequeFields(font = "Noto Sans"): ChequeFields {
  return defaultChequeFields(font);
}

export function emptyChequeTemplate(): ChequeTemplate {
  return {
    id: "",
    name: "New cheque template",
    bankAccountCode: "",
    orientation: "portrait",
    feedOrientation: "portrait",
    printerPaper: "leaf",
    pageUnit: "mm",
    paperSource: "Multi-Purpose Tray",
    printStartSide: "amount",
    pageWidthMm: 200,
    pageHeightMm: 110,
    shiftRightMm: 17,
    shiftDownMm: 10,
    widthExtendMm: 0,
    fields: defaultChequeFields(),
    payeePrefix: "**",
    payeeSuffix: "**",
    payeeWrap: false,
    amountPrefix: "**",
    amountSuffix: "**",
    amountNoTrailingZeros: false,
    wordsPrefix: "**",
    wordsSuffix: "**",
    wordsCaps: false,
    wordsWrapMm: 0,
    wordsFit: "wrap",
    wordsLineHeight: 2.2,
    crossing: "A/C Payee Only",
    wordsStyle: "UK",
    dateFormat: "DD/MM/YYYY",
    payeeRtl: false,
    fontFamily: "Noto Sans",
  };
}

export function adcbChequeTemplate(): ChequeTemplate {
  return {
    ...emptyChequeTemplate(),
    id: "chq-adcb",
    name: "ADCB Current Account",
    bankAccountCode: "1001",
  };
}

export function parseChequeFields(raw: unknown, font = "Noto Sans"): ChequeFields {
  const base = defaultChequeFields(font);
  let parsed: Partial<Record<ChequeFieldKey, Partial<ChequeFieldPos>>> = {};
  try {
    const obj = typeof raw === "string" ? JSON.parse(raw || "{}") : raw;
    if (obj && typeof obj === "object") parsed = obj as typeof parsed;
  } catch {
    parsed = {};
  }
  const out = { ...base };
  for (const key of FIELD_KEYS) {
    const hit = parsed[key];
    if (!hit) continue;
    out[key] = {
      x: Number.isFinite(Number(hit.x)) ? Number(hit.x) : base[key].x,
      y: Number.isFinite(Number(hit.y)) ? Number(hit.y) : base[key].y,
      w: Number.isFinite(Number(hit.w)) ? Number(hit.w) : base[key].w,
      font: String(hit.font || font || base[key].font),
      size: Number.isFinite(Number(hit.size)) ? Number(hit.size) : base[key].size,
    };
    if (key === "crossing") {
      const stamp = crossingStampMm(out.crossing);
      out.crossing.w = stamp.w;
      out.crossing.size = stamp.size;
    }
  }
  return out;
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const TEENS = ["Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const SCALES = ["", "Thousand", "Million", "Billion"];

function under100(n: number): string {
  if (n <= 0) return "";
  if (n < 10) return ONES[n];
  if (n < 20) return TEENS[n - 10];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

function hundreds(n: number, uk: boolean): string {
  if (n <= 0) return "";
  const h = Math.floor(n / 100);
  const rest = n % 100;
  const head = h ? `${ONES[h]} Hundred` : "";
  const tail = under100(rest);
  if (!head) return tail;
  if (!tail) return head;
  return uk ? `${head} And ${tail}` : `${head} ${tail}`;
}

function spellInt(n: number, uk: boolean): string {
  if (n <= 0) return "Zero";
  const parts: string[] = [];
  let x = n;
  let i = 0;
  while (x > 0 && i < SCALES.length) {
    const group = x % 1000;
    if (group) {
      const words = hundreds(group, uk);
      parts.unshift(SCALES[i] ? `${words} ${SCALES[i]}` : words);
    }
    x = Math.floor(x / 1000);
    i += 1;
  }
  return parts.join(" ");
}

export function spellChequeAmount(amount: number, style: ChequeWordsStyle = "UK"): string {
  const raw = Math.abs(Number(amount) || 0);
  const whole = Math.floor(raw + 1e-9);
  const fils = Math.round((raw - whole) * 100);
  const uk = style !== "US";
  const head = spellInt(whole, uk);
  if (!fils) return `${head} Only`;
  const join = uk ? "And" : "and";
  return `${head} ${join} ${under100(fils)} Fils Only`.replace(/\s+/g, " ").trim();
}

export function formatChequeNumeric(amount: number, noTrailingZeros = false): string {
  const n = Math.abs(Number(amount) || 0);
  const rounded = Math.round(n * 100) / 100;
  if (noTrailingZeros && Math.abs(rounded - Math.round(rounded)) < 0.0005) {
    return Math.round(rounded).toLocaleString("en-US");
  }
  return rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function wrapAffix(value: string, prefix: string, suffix: string): string {
  const v = String(value || "");
  return `${prefix || ""}${v}${suffix || ""}`;
}

export function formatChequeDate(iso: string, fmt: string): string {
  const s = String(iso || "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const y = m[1];
  const mo = m[2];
  const d = m[3];
  if (fmt === "DD-MM-YYYY") return `${d}-${mo}-${y}`;
  if (fmt === "YYYY-MM-DD") return `${y}-${mo}-${d}`;
  if (fmt === "DD MMM YYYY") return `${d} ${months[Number(mo) - 1] || mo} ${y}`;
  return `${d}/${mo}/${y}`;
}

/** One of each genuine crossing style — never repeat a label that prints the same stamp. */
export function uniqueCrossingOptions(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of CROSSING_OPTIONS) {
    if (seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

export function canonicalCrossing(raw: string): string {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  if (!s) return "A/C Payee Only";
  const options = uniqueCrossingOptions();
  const exact = options.find((o) => o.toLowerCase() === s.toLowerCase());
  if (exact) return exact;
  const folded = s.toLowerCase().replace(/\s*\+\s*/g, " + ").replace(/\s+or\s+/g, " + or ");
  if (/^no crossing$/.test(folded)) return "No Crossing";
  if (/^cross only$/.test(folded)) return "Cross Only";
  if (/^a\/c payee only$/.test(folded)) return "A/C Payee Only";
  if (/cross a\/c payee/.test(folded) && /not negotiable/.test(folded) && /or bearer/.test(folded)) {
    return "Cross A/C Payee + Not Negotiable + Or Bearer";
  }
  if (/cross a\/c payee/.test(folded) && /not negotiable/.test(folded)) {
    return "Cross A/C Payee + Not Negotiable";
  }
  if (/cross a\/c payee/.test(folded) && /or bearer/.test(folded)) {
    return "Cross A/C Payee + Or Bearer";
  }
  if (/^cross a\/c payee$/.test(folded)) return "Cross A/C Payee";
  if (/^a\/c payee$/.test(folded)) return "A/C Payee Only";
  return options[0];
}

export function crossingKind(crossing: string): ChequeCrossingKind {
  const c = canonicalCrossing(crossing);
  if (!c || /^no crossing$/i.test(c)) return "none";
  if (/^cross only$/i.test(c)) return "lines";
  return "diagonal";
}

export function crossingLines(crossing: string): string[] {
  const c = canonicalCrossing(crossing);
  const kind = crossingKind(c);
  if (kind === "none" || kind === "lines") return [];
  const parts = /\s\+\s/.test(c) ? c.split(/\s\+\s/) : [c];
  return parts
    .map((p) =>
      p
        .trim()
        .toUpperCase()
        .replace(/^CROSS\s+/, "")
        .trim(),
    )
    .filter(Boolean);
}

export function chequeFeed(tpl: Pick<ChequeTemplate, "feedOrientation" | "orientation">): ChequeOrientation {
  return tpl.feedOrientation || tpl.orientation || "landscape";
}

export function asPrintStartSide(v: unknown): ChequePrintStartSide {
  const s = String(v || "").toLowerCase().replace(/[_-]+/g, " ").trim();
  if (s === "crossing" || s === "crossing side" || s === "left" || s === "cross") return "crossing";
  return "amount";
}

export function chequePrintStartSide(tpl: Pick<ChequeTemplate, "printStartSide">): ChequePrintStartSide {
  return asPrintStartSide(tpl.printStartSide);
}

export function chequePaperSource(tpl: Pick<ChequeTemplate, "paperSource">): string {
  return String(tpl.paperSource || "").trim() || "Manual Feed";
}

export const CHEQUE_LEAF_SIZES = [
  { id: "190x85", label: "190 × 85 mm — ADCB / typical UAE", w: 190, h: 85 },
  { id: "180x82", label: "180 × 82 mm", w: 180, h: 82 },
  { id: "200x100", label: "200 × 100 mm — PDC leaf", w: 200, h: 100 },
  { id: "203x89", label: "203 × 89 mm — 8.0 × 3.5 in", w: 203, h: 89 },
  { id: "240x100", label: "240 × 100 mm", w: 240, h: 100 },
  { id: "custom", label: "Custom size", w: 0, h: 0 },
] as const;

export const PRINTER_PAPER_OPTIONS: Array<{ id: ChequePrinterPaper; label: string }> = [
  { id: "leaf", label: "Same as cheque leaf — PDF 1:1" },
  { id: "a4-portrait", label: "A4 portrait tray — PDF stays cheque size" },
  { id: "a4-landscape", label: "A4 landscape tray — PDF stays cheque size" },
];


export function chequeLeafSizeId(tpl: Pick<ChequeTemplate, "pageWidthMm" | "pageHeightMm">): string {
  const w = Math.round(Number(tpl.pageWidthMm) || 0);
  const h = Math.round(Number(tpl.pageHeightMm) || 0);
  const hit = CHEQUE_LEAF_SIZES.find((s) => s.w === w && s.h === h);
  return hit ? hit.id : "custom";
}

export function asPrinterPaper(v: unknown): ChequePrinterPaper {
  const s = String(v || "").toLowerCase();
  if (s === "a4-portrait") return "a4-portrait";
  if (s === "a4-landscape") return "a4-landscape";
  return "leaf";
}

export function chequePrinterPaper(tpl: Pick<ChequeTemplate, "printerPaper">): ChequePrinterPaper {
  return asPrinterPaper(tpl.printerPaper);
}

export function chequeWordsWrapMm(tpl: ChequeTemplate): number {
  return Math.max(20, Number(tpl.fields.words.w) || 108);
}

export function asPageUnit(v: unknown): ChequePageUnit {
  const s = String(v || "").toLowerCase();
  if (s === "in" || s === "inch" || s === "inches") return "in";
  return "mm";
}

export function mmFromPageUnit(value: number, unit: ChequePageUnit): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return unit === "in" ? n * 25.4 : n;
}

export function mmToPageUnit(mm: number, unit: ChequePageUnit): number {
  const n = Number(mm) || 0;
  if (unit === "in") return Math.round((n / 25.4) * 1000) / 1000;
  return Math.round(n * 100) / 100;
}

export function chequePageSizeMm(tpl: {
  pageWidthMm?: number;
  pageHeightMm?: number;
  widthExtendMm?: number;
}): { w: number; h: number } {
  return {
    w: Math.max(40, Number(tpl.pageWidthMm) || 190),
    h: Math.max(30, Number(tpl.pageHeightMm) || 85),
  };
}

/**
 * Media size for the PDF and the Windows print job.
 * Portrait feed (default): short × long paper (e.g. 100 × 267 mm).
 * Amount-side first (default) rotates 270° so the amount/signature short edge
 * is the leading edge into the printer. Crossing-side first keeps the old 90°.
 * Landscape feed: leaf W × H; amount-side first adds 180° so origin is the
 * signature corner. Never A4. Field x/y on the leaf do not change.
 */
export function chequePrintMedia(tpl: ChequeTemplate): {
  widthMm: number;
  heightMm: number;
  widthMicrons: number;
  heightMicrons: number;
  css: string;
  landscape: boolean;
  rotateDeg: number;
  leafWidthMm: number;
  leafHeightMm: number;
  feed: ChequeOrientation;
  printStartSide: ChequePrintStartSide;
} {
  const { w, h } = chequePageSizeMm(tpl);
  const feed = chequeFeed(tpl);
  const start = chequePrintStartSide(tpl);
  const portrait = feed === "portrait" && w > h;
  const pageW = portrait ? h : w;
  const pageH = portrait ? w : h;
  let rotateDeg: number;
  if (portrait) rotateDeg = start === "crossing" ? 90 : 270;
  else rotateDeg = start === "amount" ? 180 : 0;
  return {
    widthMm: pageW,
    heightMm: pageH,
    widthMicrons: Math.round(pageW * 1000),
    heightMicrons: Math.round(pageH * 1000),
    css: `@page { size: ${pageW}mm ${pageH}mm; margin: 0; }`,
    landscape: !portrait,
    rotateDeg,
    leafWidthMm: w,
    leafHeightMm: h,
    feed,
    printStartSide: start,
  };
}

export function chequeLeafWidthMm(tpl: ChequeTemplate): number {
  return chequePageSizeMm(tpl).w;
}

export function chequeLeafHeightMm(tpl: ChequeTemplate): number {
  return chequePageSizeMm(tpl).h;
}

/** Page size sent to the printer and PDF. Portrait feed uses short × long. Never A4. */
export function chequePageCss(tpl: ChequeTemplate): string {
  return chequePrintMedia(tpl).css;
}

export function chequePrinterSheetMm(_tpl: ChequeTemplate): { w: number; h: number } | null {
  return null;
}

export function stripPageAtRules(css: string): string {
  return String(css || "").replace(/@page[^{]*\{[^}]*\}/g, "");
}

/** Invoice @media print hides body * — that CSS must never reach a cheque print job. */
export function stripPrintMediaRules(css: string): string {
  const src = String(css || "");
  let out = "";
  let i = 0;
  const re = /@media[^{]*\bprint\b[^{]*\{/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    out += src.slice(i, m.index);
    let j = m.index + m[0].length;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j++];
      if (c === "{") depth++;
      else if (c === "}") depth--;
    }
    i = j;
    re.lastIndex = j;
  }
  out += src.slice(i);
  return out.replace(/body\s+\*\s*\{\s*visibility\s*:\s*hidden\s*;?\s*\}/gi, "");
}

/** Last CSS in the cheque print document — wins over collected app styles. */
export function chequePrintLeafCss(
  widthMm: number,
  heightMm: number,
  leaf?: { widthMm?: number; heightMm?: number; rotateDeg?: number },
): string {
  const w = Math.max(40, Number(widthMm) || 190);
  const h = Math.max(30, Number(heightMm) || 85);
  const leafW = Math.max(40, Number(leaf?.widthMm) || w);
  const leafH = Math.max(30, Number(leaf?.heightMm) || h);
  const rotate = Number(leaf?.rotateDeg) || 0;
  const leafBox = rotate
    ? `position:absolute!important;left:50%!important;top:50%!important;width:${leafW}mm!important;height:${leafH}mm!important;margin:0!important;transform:translate(-50%,-50%) rotate(${rotate}deg);transform-origin:center center;`
    : `position:relative;width:${leafW}mm!important;height:${leafH}mm!important;`;
  return `html,body{margin:0;padding:0;width:${w}mm;height:${h}mm;background:#fff;overflow:${rotate ? "visible" : "hidden"};color:#0c1f2e;visibility:visible!important}
@page { size: ${w}mm ${h}mm; margin: 0; }
html,body,body*,.cheque-leaf,.cheque-leaf*{visibility:visible!important}
.cheque-print-page{position:relative;width:${w}mm;height:${h}mm;overflow:visible;margin:0;padding:0;background:#fff}
.cheque-leaf{${leafBox}background:transparent!important;border:none!important;box-shadow:none!important;overflow:visible!important;color:#0c1f2e!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.cheque-guide,.no-print,.print-preview-chrome{display:none!important}
.cheque-crossing-diag-inner{display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%;box-sizing:border-box;transform:rotate(-40deg);transform-origin:left center;border-top:1.4px solid #0c1f2e;border-bottom:1.4px solid #0c1f2e;padding:0.12em 0.4em;font-weight:700;letter-spacing:0.05em;white-space:nowrap;text-transform:uppercase;line-height:1.15;text-align:center;color:#0c1f2e!important}
.cheque-crossing-blank{display:block;min-height:1.15em;height:1.15em;width:100%;color:transparent!important;font-size:inherit;line-height:1.15}
.cheque-words-line{display:block;white-space:nowrap}
.cheque-word{display:inline-block;margin-right:0.33em;white-space:nowrap}
.cheque-word:last-child{margin-right:0}
@media print{html,body,body*,.cheque-leaf,.cheque-leaf*{visibility:visible!important;color:#0c1f2e!important}.cheque-guide,.no-print{display:none!important}}`;
}

export function chequePdfFileName(payee: string, date: string, paymentNo?: string): string {
  const safe = (raw: string, fallback: string) => {
    const s = String(raw || "")
      .replace(/[<>:"/\\|?*]+/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.\s]+$/g, "");
    return (s || fallback).slice(0, 48);
  };
  const no = String(paymentNo || "").trim();
  if (no) return `Cheque-${safe(no, "No")}.pdf`;
  return `Cheque-${safe(payee, "Payee")}-${safe(date, "Date")}.pdf`;
}

/** Standalone HTML whose @page size is the cheque print job. Invoice CSS must not wrap this. */
export function buildChequePdfHtml(opts: {
  widthMm: number;
  heightMm: number;
  title: string;
  leafHtml: string;
  css: string;
  origin?: string;
  leafWidthMm?: number;
  leafHeightMm?: number;
  rotateDeg?: number;
}): string {
  const w = Math.max(40, Number(opts.widthMm) || 190);
  const h = Math.max(30, Number(opts.heightMm) || 85);
  const title = String(opts.title || "Cheque").replace(/[<>]/g, "");
  const origin = String(opts.origin || "").replace(/"/g, "");
  const css = stripPrintMediaRules(stripPageAtRules(opts.css));
  const base = origin ? `<base href="${origin}/">` : "";
  const leaf = String(opts.leafHtml || "");
  const rotateDeg = Number(opts.rotateDeg) || 0;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${base}<title>${title}</title>
<style>
${css}
${chequePrintLeafCss(w, h, {
    widthMm: opts.leafWidthMm,
    heightMm: opts.leafHeightMm,
    rotateDeg,
  })}
</style></head>
<body class="sjmr-cheque-print"><div class="cheque-print-page">${leaf}</div></body></html>`;
}

/**
 * Wrap amount-in-words on word boundaries so a seven-figure amount fits 2–3 lines.
 * Never splits a word. Line width is millimetres of the words field (or wordsWrapMm).
 */
export function wrapChequeWords(text: string, maxMm: number, fontSizePx: number): string[] {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const pxToMm = 25.4 / 96;
  const charMm = Math.max(1.1, Number(fontSizePx) || 12) * pxToMm * 0.62;
  const maxChars = Math.max(8, Math.floor(Math.max(18, Number(maxMm) || 108) / charMm));
  const words = t.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    if (!word) continue;
    const next = cur ? `${cur} ${word}` : word;
    if (cur && next.length > maxChars) {
      lines.push(cur);
      cur = word;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length >= 2) {
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    if (last.split(" ").length === 1 && prev.length + 1 + last.length <= maxChars + 6) {
      lines[lines.length - 2] = `${prev} ${last}`;
      lines.pop();
    }
  }
  return lines;
}

export function chequeWordTokens(line: string): string[] {
  return String(line || "")
    .split(" ")
    .map((w) => w.trim())
    .filter(Boolean);
}

export function chequeWordsFit(tpl: Pick<ChequeTemplate, "wordsFit">): ChequeWordsFit {
  return tpl.wordsFit === "shrink" ? "shrink" : "wrap";
}

export function chequeWordsLineHeight(tpl: Pick<ChequeTemplate, "wordsLineHeight">): number {
  const n = Number(tpl.wordsLineHeight);
  if (!Number.isFinite(n) || n <= 0) return 1.25;
  return Math.max(0.9, Math.min(2.4, n));
}

export function shrinkChequeWordsSize(text: string, maxMm: number, basePx: number): number {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const pxToMm = 25.4 / 96;
  let size = Math.max(7, Number(basePx) || 12);
  const widthOf = (s: number) => t.length * s * pxToMm * 0.62;
  const limit = Math.max(18, Number(maxMm) || 108);
  while (size > 7 && widthOf(size) > limit) size -= 0.5;
  return size;
}

export function renderedCheque(tpl: ChequeTemplate, values: ChequePrintValues) {
  const wordsRaw = spellChequeAmount(values.amount, tpl.wordsStyle);
  const words = tpl.wordsCaps ? wordsRaw.toUpperCase() : wordsRaw;
  const withAffix = wrapAffix(words, tpl.wordsPrefix, tpl.wordsSuffix);
  const fit = chequeWordsFit(tpl);
  const baseSize = tpl.fields.words.size;
  const wrapMm = chequeWordsWrapMm(tpl);
  let wordsSize = baseSize;
  let wordLines: string[];
  if (fit === "shrink") {
    wordsSize = shrinkChequeWordsSize(withAffix, wrapMm, baseSize);
    wordLines = withAffix ? [withAffix] : [];
  } else {
    wordLines = wrapChequeWords(withAffix, wrapMm, baseSize);
  }
  return {
    date: formatChequeDate(values.date, tpl.dateFormat),
    payee: wrapAffix(values.payee, tpl.payeePrefix, tpl.payeeSuffix),
    amount: wrapAffix(formatChequeNumeric(values.amount, tpl.amountNoTrailingZeros), tpl.amountPrefix, tpl.amountSuffix),
    words: withAffix,
    wordLines,
    wordsSize,
    wordsLineHeight: chequeWordsLineHeight(tpl),
    memo: values.memo || "",
    crossing: canonicalCrossing(tpl.crossing),
    kind: crossingKind(tpl.crossing),
    lines: crossingLines(tpl.crossing),
  };
}
