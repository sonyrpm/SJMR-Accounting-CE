/** Stamp and signature print height. Defaults match the current footer (24mm stamp, 14mm signature). */
export const STAMP_DEFAULT_PT = 68;
export const SIGN_DEFAULT_PT = 40;
export const MARK_MIN_PT = 20;
export const MARK_MAX_PT = 200;
export const OFFSET_MIN_PT = -150;
export const OFFSET_MAX_PT = 150;
export const OFFSET_Y_MIN_PT = -100;
export const OFFSET_Y_MAX_PT = 100;

export function clampMarkPt(value: unknown, fallback = STAMP_DEFAULT_PT): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MARK_MAX_PT, Math.max(MARK_MIN_PT, n));
}

/** Horizontal nudge in points. 0 is the current anchored position. Positive moves right. */
export function clampOffsetPt(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(OFFSET_MAX_PT, Math.max(OFFSET_MIN_PT, n));
}

/** Vertical nudge in points. Positive moves up. 0 keeps the shared baseline. */
export function clampOffsetYPt(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(OFFSET_Y_MAX_PT, Math.max(OFFSET_Y_MIN_PT, n));
}

export function marksAreCustom(stampPt: number, signPt: number): boolean {
  return stampPt !== STAMP_DEFAULT_PT || signPt !== SIGN_DEFAULT_PT;
}
