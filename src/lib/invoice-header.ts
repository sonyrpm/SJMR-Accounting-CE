export type HeaderCol = "sn" | "partNo" | "desc" | "extra" | "qty" | "unit" | "unitPrice" | "amount" | "vatPct" | "vat" | "totalAmount";

const DEFAULT_LABEL: Record<HeaderCol, { en: string; ar: string }> = {
  sn: { en: "#", ar: "م" },
  partNo: { en: "Part No.", ar: "رقم القطعة" },
  desc: { en: "Description", ar: "البيان" },
  extra: { en: "Remarks", ar: "ملاحظات" },
  qty: { en: "Qty", ar: "الكمية" },
  unit: { en: "Unit", ar: "الوحدة" },
  unitPrice: { en: "Rate", ar: "السعر" },
  amount: { en: "NET", ar: "الصافي" },
  vatPct: { en: "VAT %", ar: "نسبة الضريبة %" },
  vat: { en: "VAT 5%", ar: "الضريبة 5%" },
  totalAmount: { en: "GROSS", ar: "الإجمالي" },
};

export const FRESH_HEADER_WIDTHS: Partial<Record<HeaderCol, number>> = {
  sn: 5,
  desc: 47,
  qty: 7,
  unitPrice: 11,
  amount: 11,
  vat: 9,
  totalAmount: 10,
};

/** New-company item header, and Reset header to default. Does not include Place of Supply or other non-header switches. */
export function freshHeaderPrintOpts() {
  return {
    colSn: true,
    colPartNo: false,
    colQty: true,
    colUnit: false,
    colUnitPrice: true,
    colAmount: true,
    colVatPct: false,
    colVat: true,
    colTotalAmount: true,
    headerWidths: FRESH_HEADER_WIDTHS,
    headerLabels: { unitPrice: { en: "Rate", ar: "السعر" } },
  };
}

export const HEADER_BASE_WIDTH: Record<HeaderCol, number> = {
  sn: 6,
  partNo: 10,
  desc: 32,
  extra: 12,
  qty: 8,
  unit: 8,
  unitPrice: 12,
  amount: 12,
  vatPct: 8,
  vat: 10,
  totalAmount: 10,
};

export type HeaderLabels = Partial<Record<HeaderCol, { en?: string; ar?: string }>>;

export function safeHex(raw: unknown, fallback: string) {
  const s = String(raw || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

export function clampHeaderPt(raw: unknown) {
  const n = Math.round(Number(raw));
  const snapped = Number.isFinite(n) ? Math.max(6, Math.min(16, n)) : 10;
  return { value: snapped, over: Number.isFinite(Number(raw)) && Number(raw) > 16 };
}

export function clampHeaderPad(raw: unknown) {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) ? Math.max(2, Math.min(15, n)) : 4;
}

export function defaultHeaderLabel(col: HeaderCol) {
  return DEFAULT_LABEL[col];
}

export function headerLabel(col: HeaderCol, labels: HeaderLabels | undefined) {
  const base = DEFAULT_LABEL[col];
  const custom = labels?.[col];
  const en = String(custom?.en || "").trim();
  const ar = String(custom?.ar || "").trim();
  return {
    en: (en || base.en).slice(0, 40),
    ar: (ar || base.ar).slice(0, 40),
  };
}

export function parseHeaderLabels(raw: unknown): HeaderLabels | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: HeaderLabels = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const row = value as { en?: unknown; ar?: unknown };
    out[key as HeaderCol] = {
      en: String(row.en || "").slice(0, 40),
      ar: String(row.ar || "").slice(0, 40),
    };
  }
  return out;
}

const MIN_COL = 5;
const MAX_COL = 80;

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

/** Visible widths. Every column except Description stays at its stored or base width. Description takes whatever is left so the row is exactly 100%. */
export function columnWidths(visible: HeaderCol[], stored?: Partial<Record<HeaderCol, number>>) {
  const out: Partial<Record<HeaderCol, number>> = {};
  const sink: HeaderCol | undefined = visible.includes("desc") ? "desc" : visible[0];
  for (const col of visible) {
    if (col === sink) continue;
    const custom = stored?.[col];
    out[col] = typeof custom === "number" && custom > 0 ? round1(custom) : HEADER_BASE_WIDTH[col];
  }
  const others = round1(visible.filter((col) => col !== sink).reduce((total, col) => total + (out[col] || 0), 0));
  if (sink) out[sink] = round1(100 - others);
  return out;
}

function partnerFor(visible: HeaderCol[], base: Partial<Record<HeaderCol, number>>, except: HeaderCol) {
  const others = visible.filter((col) => col !== except);
  let best = others[0];
  for (const col of others) {
    if ((base[col] || 0) >= (base[best] || 0)) best = col;
  }
  return best;
}

/** One edit moves only the edited column and Description (or, if Description itself is edited, Description and the widest other column). */
export function setColumnWidth(visible: HeaderCol[], current: Partial<Record<HeaderCol, number>>, col: HeaderCol, next: number) {
  const base = columnWidths(visible, current);
  if (!visible.includes(col) || visible.length < 2) return base;
  const sink = col === "desc" ? partnerFor(visible, base, "desc") : "desc";
  if (!sink || !visible.includes(sink)) return base;
  const others = visible.filter((item) => item !== col && item !== sink);
  const otherSum = round1(others.reduce((total, item) => total + (base[item] || 0), 0));
  const pair = round1(100 - otherSum);
  const maxAnchor = Math.min(MAX_COL, round1(pair - MIN_COL));
  let target = Math.max(MIN_COL, Math.min(maxAnchor, round1(next)));
  let sinkNext = round1(pair - target);
  if (sinkNext < MIN_COL) {
    sinkNext = MIN_COL;
    target = round1(pair - MIN_COL);
  }
  if (sinkNext > MAX_COL) {
    target = round1(pair - MAX_COL);
  }
  target = Math.max(MIN_COL, Math.min(MAX_COL, round1(target)));
  sinkNext = round1(100 - otherSum - target);
  const result: Partial<Record<HeaderCol, number>> = {};
  for (const item of visible) {
    if (item === col) result[item] = target;
    else if (item === sink) result[item] = sinkNext;
    else result[item] = base[item];
  }
  return result;
}

/** Show or hide one column. Its width moves entirely to or from Description. Other columns stay put. */
export function widthsForVisible(visible: HeaderCol[], previous: Partial<Record<HeaderCol, number>>, opened?: HeaderCol) {
  const draft: Partial<Record<HeaderCol, number>> = {};
  for (const col of visible) {
    if (col === "desc") continue;
    if (col === opened) draft[col] = HEADER_BASE_WIDTH[col];
    else if (typeof previous[col] === "number" && previous[col]! > 0) draft[col] = round1(previous[col]!);
    else draft[col] = HEADER_BASE_WIDTH[col];
  }
  return columnWidths(visible, draft);
}
