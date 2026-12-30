// Fix 673: the PAID stamp that replaces the old RECEIVED stamp on every layout and every country.
// Options are saved per layout in invoice_print_opts.paidStamp. Nothing here touches money.

export type PaidPlace = "desc" | "mid" | "amt" | "bot";

export const PAID_PLACES: { id: PaidPlace; label: string }[] = [
  { id: "desc", label: "Over the description column" },
  { id: "mid", label: "Middle of the table" },
  { id: "amt", label: "Over the amount columns" },
  { id: "bot", label: "Bottom of the table" },
];

export const PAID_LIMITS = { sizeMin: 40, sizeMax: 250, sizeStep: 5, moveMm: 60, tiltMin: -15, tiltMax: 15, strengthMin: 40, strengthMax: 100 } as const;

export type PaidStampOpts = {
  /** undefined = follow the company default (shown for books made before this stamp existed, hidden for new companies). */
  on?: boolean;
  uneven: boolean;
  place: PaidPlace;
  sizePct: number;
  xMm: number;
  yMm: number;
  tiltDeg: number;
  strengthPct: number;
  date: boolean;
  arabic: boolean;
};

export const PAID_DEFAULTS: PaidStampOpts = {
  uneven: true, place: "desc", sizePct: 100, xMm: 0, yMm: 0, tiltDeg: -7, strengthPct: 88, date: true, arabic: false,
};

const clamp = (v: unknown, min: number, max: number, fallback: number, step = 0): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || v === "" || v === null) return fallback;
  const c = Math.min(max, Math.max(min, n));
  return step ? Math.round(c / step) * step : c;
};

export function parsePaidStamp(raw: unknown): PaidStampOpts {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const bool = (k: string, fallback: boolean) => (typeof o[k] === "boolean" ? (o[k] as boolean) : fallback);
  const place = PAID_PLACES.some((p) => p.id === o.place) ? (o.place as PaidPlace) : PAID_DEFAULTS.place;
  return {
    ...(typeof o.on === "boolean" ? { on: o.on } : {}),
    uneven: bool("uneven", PAID_DEFAULTS.uneven),
    place,
    sizePct: clamp(o.sizePct, PAID_LIMITS.sizeMin, PAID_LIMITS.sizeMax, PAID_DEFAULTS.sizePct, 1),
    xMm: clamp(o.xMm, -PAID_LIMITS.moveMm, PAID_LIMITS.moveMm, 0, 0.1),
    yMm: clamp(o.yMm, -PAID_LIMITS.moveMm, PAID_LIMITS.moveMm, 0, 0.1),
    tiltDeg: clamp(o.tiltDeg, PAID_LIMITS.tiltMin, PAID_LIMITS.tiltMax, PAID_DEFAULTS.tiltDeg, 1),
    strengthPct: clamp(o.strengthPct, PAID_LIMITS.strengthMin, PAID_LIMITS.strengthMax, PAID_DEFAULTS.strengthPct, 1),
    date: bool("date", PAID_DEFAULTS.date),
    arabic: bool("arabic", PAID_DEFAULTS.arabic),
  };
}

/** Is the stamp printed? A choice saved in Invoice Design wins; the old "Hide received stamp" tick still hides it; otherwise the company default applies. */
export function paidStampShown(
  opts: { paidStamp?: PaidStampOpts; hideReceivedStamp?: boolean },
  settings: { paid_stamp_on?: boolean | null } | null | undefined,
): boolean {
  if (typeof opts.paidStamp?.on === "boolean") return opts.paidStamp.on;
  if (opts.hideReceivedStamp === true) return false;
  return settings?.paid_stamp_on !== false;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "18 NOV 2026" from an ISO date or timestamp. Empty when the text is not a date. */
export function stampDateText(value: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? "").trim());
  if (!m) return "";
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${day} ${MONTHS[month - 1]} ${m[1]}`;
}

/** Stamp width at 100 % and the picture's height for the rows that are shown. */
export const PAID_BASE_MM = 42;
export const PAID_VIEW_W = 200;

export function paidView(showDate: boolean, showArabic: boolean): { h: number; paidY: number; lineY: number; arabicY: number; dateY: number } {
  if (showDate && showArabic) return { h: 112, paidY: 50, lineY: 58, arabicY: 79, dateY: 98 };
  if (showDate) return { h: 92, paidY: 52, lineY: 59, arabicY: 0, dateY: 75 };
  if (showArabic) return { h: 92, paidY: 52, lineY: 59, arabicY: 78, dateY: 0 };
  return { h: 70, paidY: 52, lineY: 0, arabicY: 0, dateY: 0 };
}

export function paidSizeMm(sizePct: number, showDate: boolean, showArabic: boolean): { w: number; h: number } {
  const w = (PAID_BASE_MM * sizePct) / 100;
  return { w, h: (w * paidView(showDate, showArabic).h) / PAID_VIEW_W };
}

export type StampBox = { left: number; top: number; width: number; height: number };

/** Fix 940: the blank height the stamp needs under the last item (the free space placePaidStamp() looks for). */
export function paidRoomMm(o: PaidStampOpts, hasDate: boolean, arabicOk: boolean): number {
  const size = paidSizeMm(o.sizePct, hasDate && o.date, arabicOk && o.arabic), rad = (Math.abs(o.tiltDeg) * Math.PI) / 180;
  return Math.ceil(size.w * Math.sin(rad) + size.h * Math.cos(rad) + 7);
}

/**
 * Where the middle of the stamp goes, in the same unit as the boxes. It always stays inside the item table:
 * the place chooses the starting point, the nudge moves it, and the result is held inside the table (a stamp larger than the table is centred).
 */
export function placePaidStamp(args: {
  place: PaidPlace;
  table: StampBox;
  area: StampBox;
  column: StampBox;
  stampW: number;
  stampH: number;
  tiltDeg: number;
  dx: number;
  dy: number;
  pad: number;
  /** Bottom edge of the last row that has text. The stamp starts in the free space under it when there is room. */
  contentBottom?: number;
}): { x: number; y: number } {
  const { place, table, area, column, stampW, stampH, tiltDeg, dx, dy, pad, contentBottom } = args;
  const rad = (Math.abs(tiltDeg) * Math.PI) / 180;
  const hw = (stampW * Math.cos(rad) + stampH * Math.sin(rad)) / 2;
  const hh = (stampW * Math.sin(rad) + stampH * Math.cos(rad)) / 2;
  const columnX = column.left + column.width / 2;
  const tableX = table.left + table.width / 2;
  const areaBottom = area.top + area.height;
  const freeTop = Math.min(areaBottom, Math.max(contentBottom ?? area.top, area.top));
  // Free space under the last item: the stamp sits just below it. A full table has none, so the stamp goes in the middle of the items.
  const areaY = areaBottom - freeTop >= hh * 2 + pad * 3 ? freeTop + pad * 2 + hh : area.top + area.height / 2;
  let x = columnX;
  let y = areaY;
  if (place === "mid") x = tableX;
  else if (place === "amt") x = table.left + table.width * 0.8;
  else if (place === "bot") y = area.top + area.height - hh - pad;
  x += dx;
  y += dy;
  const clampTo = (v: number, lo: number, hi: number) => (hi - lo < 0 ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  return {
    x: clampTo(x, table.left + hw, table.left + table.width - hw),
    y: clampTo(y, table.top + hh, table.top + table.height - hh),
  };
}
