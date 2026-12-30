/** Side menu text size (Fix 136): two sizes in pt, kept per PC and limited to a safe range. Pure rules + a small browser part. */

export type NavFont = { item: number; group: number };

/** Safe limits in pt. The original sizes (Fix 135) are 11.25 pt (15 px) for screens and 12 pt (16 px) for group titles. */
export const NAV_FONT_LIMITS = { item: { min: 9, max: 14 }, group: { min: 10, max: 15 } } as const;
export const DEFAULT_NAV_FONT: NavFont = { item: 11.25, group: 12 };
export const NAV_FONT_KEY = "sjmr.nav-font";

export function clampNavPt(kind: keyof NavFont, value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_NAV_FONT[kind];
  const { min, max } = NAV_FONT_LIMITS[kind];
  return Math.round(Math.min(max, Math.max(min, n)) * 4) / 4;
}

export function ptToPx(pt: number): number {
  return Math.round((pt * 4) / 3 * 100) / 100;
}

export function normalizeNavFont(raw: unknown): NavFont {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { item: clampNavPt("item", o.item ?? DEFAULT_NAV_FONT.item), group: clampNavPt("group", o.group ?? DEFAULT_NAV_FONT.group) };
}

export function readNavFont(storage: Pick<Storage, "getItem"> | null | undefined): NavFont {
  try {
    const raw = storage?.getItem(NAV_FONT_KEY);
    return raw ? normalizeNavFont(JSON.parse(raw)) : { ...DEFAULT_NAV_FONT };
  } catch {
    return { ...DEFAULT_NAV_FONT };
  }
}

export function writeNavFont(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, font: NavFont) {
  try {
    const next = normalizeNavFont(font);
    if (next.item === DEFAULT_NAV_FONT.item && next.group === DEFAULT_NAV_FONT.group) storage?.removeItem(NAV_FONT_KEY);
    else storage?.setItem(NAV_FONT_KEY, JSON.stringify(next));
  } catch {
    /* blocked storage: the size lasts until the window closes */
  }
}

/** Puts the sizes on the page; the menu reads --nav-item-size and --nav-group-size. */
export function applyNavFont(font: NavFont, root: { style: { setProperty(name: string, value: string): void } } | null | undefined) {
  const next = normalizeNavFont(font);
  root?.style.setProperty("--nav-item-size", `${ptToPx(next.item)}px`);
  root?.style.setProperty("--nav-group-size", `${ptToPx(next.group)}px`);
}

/** Side menu width (Fix 138): fixed, in px, per PC; the menu never changes width when a group opens or a scroll bar appears. */
export const NAV_WIDTH_LIMITS = { min: 224, max: 360 } as const;
export const DEFAULT_NAV_WIDTH = 256;
export const NAV_WIDTH_KEY = "sjmr.nav-width";
export const NAV_CHANGE_EVENT = "sjmr-nav-change";

export function clampNavWidth(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_NAV_WIDTH;
  return Math.min(NAV_WIDTH_LIMITS.max, Math.max(NAV_WIDTH_LIMITS.min, n));
}

export function readNavWidth(storage: Pick<Storage, "getItem"> | null | undefined): number {
  try {
    const raw = storage?.getItem(NAV_WIDTH_KEY);
    return raw ? clampNavWidth(raw) : DEFAULT_NAV_WIDTH;
  } catch {
    return DEFAULT_NAV_WIDTH;
  }
}

export function writeNavWidth(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, width: number) {
  try {
    const next = clampNavWidth(width);
    if (next === DEFAULT_NAV_WIDTH) storage?.removeItem(NAV_WIDTH_KEY);
    else storage?.setItem(NAV_WIDTH_KEY, String(next));
  } catch {
    /* blocked storage: the width lasts until the window closes */
  }
}

export function applyNavWidth(width: number, root: { style: { setProperty(name: string, value: string): void } } | null | undefined) {
  root?.style.setProperty("--nav-width", `${clampNavWidth(width)}px`);
}

/**
 * Pinned row: two buttons per row. A name that does not fit at the menu font size gets a smaller font, worked out from the fixed
 * menu width and the text length only, so the size never depends on what is open or scrolling. Never below 9 px.
 */
export function pinnedFontPx(label: string, basePx: number, menuWidthPx: number): number {
  const inner = menuWidthPx - 24; // nav padding left + right
  const button = (inner - 6 - 8) / 2; // gap between the two buttons, row padding
  const text = button - 20; // button padding
  const need = Math.max(1, String(label).length) * 0.56; // average width of one character, in em
  return Math.round(Math.max(9, Math.min(basePx, text / need)) * 10) / 10;
}

/**
 * Side menu row height (Fix 317): the space above and below each menu line, in px, per PC. Smaller = more lines fit and
 * less scrolling. Standard 8 px (the size before Fix 317).
 */
export const NAV_ROW_LIMITS = { min: 2, max: 12 } as const;
export const DEFAULT_NAV_ROW = 8;
export const NAV_ROW_KEY = "sjmr.nav-row";

export function clampNavRow(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_NAV_ROW;
  return Math.min(NAV_ROW_LIMITS.max, Math.max(NAV_ROW_LIMITS.min, n));
}

export function readNavRow(storage: Pick<Storage, "getItem"> | null | undefined): number {
  try {
    const raw = storage?.getItem(NAV_ROW_KEY);
    return raw ? clampNavRow(raw) : DEFAULT_NAV_ROW;
  } catch {
    return DEFAULT_NAV_ROW;
  }
}

export function writeNavRow(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, pad: number) {
  try {
    const next = clampNavRow(pad);
    if (next === DEFAULT_NAV_ROW) storage?.removeItem(NAV_ROW_KEY);
    else storage?.setItem(NAV_ROW_KEY, String(next));
  } catch {
    /* blocked storage: the size lasts until the window closes */
  }
}

/** The menu reads --nav-row-pad: top and bottom padding of every line (also the space under the Dashboard link). */
export function applyNavRow(pad: number, root: { style: { setProperty(name: string, value: string): void } } | null | undefined) {
  const next = clampNavRow(pad);
  root?.style.setProperty("--nav-row-pad", `${next}px`);
}
