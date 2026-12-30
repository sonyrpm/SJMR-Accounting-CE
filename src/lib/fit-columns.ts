/**
 * Fix 311: "Widen number columns to fit big amounts" (Invoice Design > Item table, per layout, default Off).
 * A number column grows only when its longest printed figure does not fit, and only by what that figure needs plus the chosen gap
 * on each side. Description gives up exactly that width and never goes below DESC_MIN_PCT of the table. The font never changes.
 * Off, or when every figure already fits, the widths are returned unchanged (same object values).
 */
export const FIT_GAP_MIN = 0;
export const FIT_GAP_MAX = 6;
export const DESC_MIN_PCT = 20;
/** A4 210 mm less the 11 mm side margins: the narrowest item table of the layouts, so the percentages come out on the safe side. */
export const TABLE_MM = 188;
const PT_MM = 25.4 / 72;
/** Fonts round and printers differ: measure a little wide. */
const SAFETY = 1.06;
/** The two cell borders. */
const BORDER_MM = 0.5;
/** The UAE item table's own cell padding (5px each side). The gap setting is the least space kept; the cell padding is never less. */
export const UAE_CELL_PAD_MM = (5 * 25.4) / 96;

/** The space between a figure and its column line, in pt. null (empty) = the layout's own cell padding. */
export function fitGapPt(raw: unknown): number | null {
  const n = Number(raw);
  if (raw == null || raw === "" || typeof raw === "boolean" || !Number.isFinite(n)) return null;
  return Math.min(FIT_GAP_MAX, Math.max(FIT_GAP_MIN, Math.round(n * 2) / 2));
}

/** Width of text in em for Arial / Helvetica (the invoice font; figures use tabular digits). Unknown letters count wide. */
export function textEm(text: string, bold = false): number {
  let em = 0;
  for (const ch of String(text || "")) {
    if (/[0-9]/.test(ch)) em += 0.556;
    else if (ch === "," || ch === "." || ch === " " || ch === ":") em += 0.278;
    else if (ch === "-" || ch === "(" || ch === ")") em += 0.333;
    else if (ch === "%") em += 0.889;
    else if (/[A-Z]/.test(ch)) em += 0.722;
    else if (/[a-z]/.test(ch)) em += 0.556;
    else em += 1;
  }
  return bold ? em * 1.05 : em;
}

/** Width of the widest heading line in em (English line, Arabic line), bold, so a heading stays on its own line. Arabic letters about 0.55 em. */
export function headingEm(...texts: string[]): number {
  let best = 0;
  for (const t of texts) {
    let em = 0;
    for (const ch of String(t || "").trim()) em += /[\u0600-\u06ff]/.test(ch) ? 0.55 : textEm(ch, true);
    if (em > best) best = em;
  }
  return best;
}

/** Width of a printed amount: the currency mark (image or text), the gap after it, then the figure. */
export function moneyEm(figure: string, mark: { imageEm?: number; text?: string } | null, bold = false): number {
  const markEm = !mark ? 0 : mark.text ? textEm(mark.text, bold) : Number(mark.imageEm || 0);
  return textEm(figure, bold) + (markEm > 0 ? markEm + 0.35 : 0);
}

/** The heading/body em that fills maxPct of the table with the same padding and border as fitColumnWidths. */
export function usedEmForPct(
  maxPct: number,
  p: { fontPt: number; tableMm?: number; gapPt?: number | null; padMm?: number },
): number {
  const tableMm = Number(p.tableMm) > 0 ? Number(p.tableMm) : TABLE_MM;
  const padMm = Number(p.padMm) >= 0 ? Number(p.padMm) : UAE_CELL_PAD_MM;
  const gap = fitGapPt(p.gapPt);
  const gapMm = gap == null ? padMm : gap * PT_MM;
  const fontPt = Math.max(1, Number(p.fontPt) || 10);
  const maxTextMm = (Number(maxPct) / 100) * tableMm - 2 * gapMm - BORDER_MM;
  if (!(maxTextMm > 0)) return 0;
  return maxTextMm / (fontPt * PT_MM);
}

/** Cap a column's needEm so its fitted width does not exceed maxPct of the table. The heading can still win (never narrower than the heading). */
export function capNeedEm(
  needEm: number,
  p: { fontPt: number; tableMm?: number; gapPt?: number | null; padMm?: number; headEm?: number; maxPct: number },
): number {
  const tableMm = Number(p.tableMm) > 0 ? Number(p.tableMm) : TABLE_MM;
  const padMm = Number(p.padMm) >= 0 ? Number(p.padMm) : UAE_CELL_PAD_MM;
  const gap = fitGapPt(p.gapPt);
  const gapMm = gap == null ? padMm : gap * PT_MM;
  const fontPt = Math.max(1, Number(p.fontPt) || 10);
  const headEm = Math.max(0, Number(p.headEm) || 0);
  const maxTextMm = (Number(p.maxPct) / 100) * tableMm - 2 * gapMm - BORDER_MM;
  if (!(maxTextMm > 0) || !(needEm > 0)) return needEm;
  const maxUsedEm = maxTextMm / (fontPt * PT_MM);
  if (headEm >= maxUsedEm) return needEm;
  return Math.min(needEm, maxUsedEm / SAFETY);
}

/** gapPt: the space actually used (a chosen gap is made smaller, 0.5 pt at a time, when the figures would not fit with it). */
export type FitResult = { widths: Record<string, number>; descFactor: number; changed: boolean; gapPt: number | null };

/**
 * widths: the layout's normal column widths in percent (they add up to 100). needEm: the longest printed text per number column in em.
 * Returns new percentages: grown columns get what they need, Description loses the same total.
 */
export function fitColumnWidths(p: {
  cols: string[];
  widths: Partial<Record<string, number>>;
  needEm: Partial<Record<string, number>>;
  fontPt: number;
  gapPt?: number | null;
  tableMm?: number;
  /** The layout's own padding on each side of a cell, in mm. */
  padMm?: number;
  /** Fix 313: heading width per column in em. Given = every number column is sized to its biggest figure + the space
   * (it also shrinks), never narrower than its heading; Description gets the difference. */
  headEm?: Partial<Record<string, number>>;
}): FitResult {
  const base: Record<string, number> = {};
  for (const c of p.cols) base[c] = Number(p.widths[c] || 0);
  const desc = p.cols.includes("desc") ? "desc" : "";
  if (!desc) return { widths: base, descFactor: 1, changed: false, gapPt: fitGapPt(p.gapPt) };
  const tableMm = Number(p.tableMm) > 0 ? Number(p.tableMm) : TABLE_MM;
  const padMm = Number(p.padMm) >= 0 ? Number(p.padMm) : UAE_CELL_PAD_MM;
  // The number cells get exactly this padding when a gap is set (print-sheet / gst CSS), else the layout's own.
  const gap = fitGapPt(p.gapPt);
  const gapMm = gap == null ? padMm : gap * PT_MM;
  const fontPt = Math.max(1, Number(p.fontPt) || 10);
  const original = { ...base };
  let freed = 0;
  if (p.headEm) {
    for (const c of p.cols) {
      if (c === desc) continue;
      const em = Number(p.needEm[c] || 0);
      if (!(em > 0)) continue;
      const textMm = Math.max(em * SAFETY, Number(p.headEm[c] || 0)) * fontPt * PT_MM;
      const tightPct = Math.ceil(((textMm + 2 * gapMm + BORDER_MM) / tableMm) * 1000) / 10;
      if (tightPct < base[c]) {
        freed += base[c] - tightPct;
        base[c] = tightPct;
      }
    }
    if (freed > 0) base[desc] = Math.round((base[desc] + freed) * 10) / 10;
  }
  const grow: Record<string, number> = {};
  let wanted = 0;
  for (const c of p.cols) {
    if (c === desc) continue;
    const em = Number(p.needEm[c] || 0);
    if (!(em > 0)) continue;
    const textMm = em * fontPt * PT_MM;
    // Decide with the exact width (a figure that fits today never moves a column); widen with a little to spare.
    const exactPct = ((textMm + 2 * gapMm + BORDER_MM) / tableMm) * 100;
    const needPct = Math.ceil(((textMm * SAFETY + 2 * gapMm + BORDER_MM) / tableMm) * 1000) / 10;
    if (exactPct > base[c] && needPct > base[c]) {
      grow[c] = Math.round((needPct - base[c]) * 10) / 10;
      wanted += grow[c];
    }
  }
  const descOf = (w: Record<string, number>) => (original[desc] > 0 ? w[desc] / original[desc] : 1);
  if (!(wanted > 0)) return { widths: base, descFactor: freed > 0 ? descOf(base) : 1, changed: freed > 0, gapPt: gap };
  const room = Math.max(0, base[desc] - DESC_MIN_PCT);
  // Not enough room for the chosen gap: try a smaller one before the figures are squeezed.
  if (gap != null && gap > 0 && wanted > room) return fitColumnWidths({ ...p, gapPt: Math.max(0, gap - 0.5) });
  if (!(room > 0)) return { widths: base, descFactor: freed > 0 ? descOf(base) : 1, changed: freed > 0, gapPt: gap };
  const scale = wanted > room ? room / wanted : 1;
  const out: Record<string, number> = { ...base };
  let given = 0;
  for (const [c, extra] of Object.entries(grow)) {
    const add = Math.floor(extra * scale * 10) / 10;
    out[c] = Math.round((base[c] + add) * 10) / 10;
    given += add;
  }
  out[desc] = Math.round((base[desc] - given) * 10) / 10;
  return { widths: out, descFactor: descOf(out), changed: given > 0 || freed > 0, gapPt: gap };
}

/** Same rule for layouts that set their columns in millimetres (India GST layouts). */
export function fitColumnMm(p: { mm: number[]; descIndex: number; needEm: Array<number | undefined>; fontPt: number; gapPt?: number | null; padMm?: number; headEm?: Array<number | undefined> }): { mm: number[]; descFactor: number; changed: boolean; gapPt: number | null } {
  const total = p.mm.reduce((a, b) => a + b, 0);
  if (!(total > 0) || p.descIndex < 0) return { mm: p.mm.slice(), descFactor: 1, changed: false, gapPt: fitGapPt(p.gapPt) };
  const cols = p.mm.map((_, i) => (i === p.descIndex ? "desc" : `c${i}`));
  const widths: Record<string, number> = {};
  const needEm: Record<string, number> = {};
  p.mm.forEach((w, i) => {
    widths[cols[i]] = (w / total) * 100;
    const e = p.needEm[i];
    if (i !== p.descIndex && e && e > 0) needEm[cols[i]] = e;
  });
  let headEm: Record<string, number> | undefined;
  if (p.headEm) {
    headEm = {};
    p.headEm.forEach((e, i) => {
      if (e && e > 0) headEm![cols[i]] = e;
    });
  }
  const fit = fitColumnWidths({ cols, widths, needEm, fontPt: p.fontPt, gapPt: p.gapPt, tableMm: total, padMm: p.padMm, headEm });
  if (!fit.changed) return { mm: p.mm.slice(), descFactor: 1, changed: false, gapPt: fit.gapPt };
  return { mm: cols.map((c) => Math.round(((fit.widths[c] * total) / 100) * 100) / 100), descFactor: fit.descFactor, changed: true, gapPt: fit.gapPt };
}
