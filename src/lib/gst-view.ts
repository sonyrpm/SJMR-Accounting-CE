/**
 * Fix 359: the Invoice Design options that suit an India GST tax invoice. They are a group of their own (`gstView` inside the layout's
 * print options), not the UAE ticks: the UAE defaults (for example "GST %" column hidden, customer signature on) would change the print of
 * existing India invoices. Every field is optional; unset = what the layout printed before this fix.
 *
 * Not offered on purpose (a GST invoice needs them): the seller GSTIN, the place of supply, HSN / SAC, the description, the taxable amount
 * and the tax rows. Not offered because they do nothing here: column widths (automatic), signature offsets, repeat header.
 */
export const GST_COL_KEYS = ["sn", "qty", "unit", "rate", "gstPct", "gst", "total"] as const;
export type GstColKey = (typeof GST_COL_KEYS)[number];

/** The columns each GST layout can hide (the others are fixed), in print order. */
export const GST_LAYOUT_COLS: Record<string, readonly GstColKey[]> = {
  "gst-tally": ["sn", "qty", "rate", "unit"],
  "gst-sample1": ["sn", "qty", "rate", "gstPct"],
  "gst-sample2": ["sn", "qty", "rate", "gstPct"],
  "gst-professional": ["sn", "qty", "rate", "gstPct", "gst", "total"],
  "gst-zoho": ["sn", "qty", "rate", "gstPct"],
};

export const GST_COL_LABELS: Record<GstColKey, string> = {
  sn: "Sr. No.", qty: "Quantity", unit: "Unit (per)", rate: "Rate", gstPct: "GST %", gst: "GST amount", total: "Line total",
};

export type GstView = {
  /** Company block */
  logo?: boolean; companyName?: boolean; address?: boolean; phone?: boolean; email?: boolean;
  /** Off until turned on */
  website?: boolean; time?: boolean;
  /** Invoice details */
  doNo?: boolean; poNo?: boolean; terms?: boolean;
  /** Off until turned on: the invoice's own notes under the items */
  notes?: boolean;
  /** Amount in words */
  words?: boolean;
  /** Bank details block (on by default) */
  bank?: boolean;
  /** Item table columns (only the ones the layout can hide) and their headings */
  cols?: Partial<Record<GstColKey, boolean>>;
  labels?: Partial<Record<GstColKey, string>>;
  /** Signature area */
  received?: boolean; delivered?: boolean; signCompany?: boolean; signCustomer?: boolean;
  signText?: string; custSignText?: string;
  /** Totals font size (pt, 0 / unset = the layout's own) */
  totalsPt?: number;
};

const BOOLS = ["logo", "companyName", "address", "phone", "email", "website", "time", "doNo", "poNo", "terms", "notes", "words", "bank", "received", "delivered", "signCompany", "signCustomer"] as const;

const clean = (v: unknown, max: number): string => Array.from(String(v ?? "")).filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("").trim().slice(0, max);

/** Reads the saved group; anything unknown is dropped, text is cut, numbers are checked. */
export function parseGstView(raw: unknown): GstView {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: GstView = {};
  for (const k of BOOLS) if (typeof src[k] === "boolean") out[k] = src[k] as boolean;
  const cols = src.cols && typeof src.cols === "object" ? (src.cols as Record<string, unknown>) : {};
  const colOut: Partial<Record<GstColKey, boolean>> = {};
  for (const k of GST_COL_KEYS) if (typeof cols[k] === "boolean") colOut[k] = cols[k] as boolean;
  if (Object.keys(colOut).length) out.cols = colOut;
  const labels = src.labels && typeof src.labels === "object" ? (src.labels as Record<string, unknown>) : {};
  const labelOut: Partial<Record<GstColKey, string>> = {};
  for (const k of GST_COL_KEYS) {
    const t = clean(labels[k], 24);
    if (t) labelOut[k] = t;
  }
  if (Object.keys(labelOut).length) out.labels = labelOut;
  const sign = clean(src.signText, 60);
  if (sign) out.signText = sign;
  const cust = clean(src.custSignText, 60);
  if (cust) out.custSignText = cust;
  const pt = Number(src.totalsPt);
  if (Number.isFinite(pt) && pt >= 6 && pt <= 14) out.totalsPt = Math.round(pt * 2) / 2;
  return out;
}

export type GstViewResolved = {
  logo: boolean; companyName: boolean; address: boolean; phone: boolean; email: boolean; website: boolean; time: boolean;
  doNo: boolean; poNo: boolean; terms: boolean; notes: boolean; words: boolean; bank: boolean;
  received: boolean; delivered: boolean; signCompany: boolean; signCustomer: boolean; signText: string; custSignText: string;
  totalsPt: number;
  /** column on / off for the columns this layout can hide (the others are not listed = always shown) */
  col: Partial<Record<GstColKey, boolean>>;
  label: (key: GstColKey, fallback: string) => string;
  /** at least one column of this layout is hidden */
  anyHidden: boolean;
};

/** Which hideable column each printed column is (null = always printed), in the layout's column order. */
export const GST_COL_ORDER: Record<string, readonly (GstColKey | null)[]> = {
  "gst-tally": ["sn", null, null, "qty", "rate", "unit", null],
  "gst-sample1": ["sn", null, null, "qty", "rate", "gstPct", null],
  "gst-sample2": ["sn", null, null, "qty", "rate", "gstPct", null],
  "gst-zoho": ["sn", null, null, "qty", "rate", "gstPct", null],
  "gst-professional": ["sn", null, null, "qty", "rate", null, "gstPct", "gst", "total"],
};

/** What each layout printed before this fix (the defaults), so an unchanged setting never changes an existing invoice. */
const CUSTOMER_SIGN_DEFAULT: Record<string, boolean> = { "gst-sample1": true, "gst-professional": true, "gst-zoho": true, "gst-sample2": true, "gst-tally": false };

const DONO_DEFAULT: Record<string, boolean> = { "gst-zoho": false, "gst-professional": false };

export function resolveGstView(layout: string, view: GstView | undefined, hideQtyRate = false): GstViewResolved {
  const v = view || {};
  const layoutCols = GST_LAYOUT_COLS[layout] || [];
  const col: Partial<Record<GstColKey, boolean>> = {};
  for (const k of layoutCols) col[k] = v.cols?.[k] !== false;
  // the older "Leave out Quantity, Rate and per" switch is the same as hiding those three
  if (hideQtyRate) for (const k of ["qty", "rate", "unit"] as const) if (k in col) col[k] = false;
  return {
    logo: v.logo !== false, companyName: v.companyName !== false, address: v.address !== false, phone: v.phone !== false, email: v.email !== false,
    website: v.website === true, time: v.time === true,
    doNo: typeof v.doNo === "boolean" ? v.doNo : DONO_DEFAULT[layout] !== false, poNo: v.poNo !== false, terms: v.terms !== false, notes: v.notes === true, words: v.words !== false, bank: v.bank !== false,
    received: v.received === true, delivered: v.delivered === true,
    signCompany: v.signCompany !== false,
    signCustomer: typeof v.signCustomer === "boolean" ? v.signCustomer : (CUSTOMER_SIGN_DEFAULT[layout] ?? false),
    signText: v.signText || "", custSignText: v.custSignText || "",
    totalsPt: v.totalsPt || 0,
    col,
    label: (key, fallback) => v.labels?.[key] || fallback,
    anyHidden: Object.values(col).some((x) => x === false),
  };
}

/** Widths (mm) of the columns that stay: a hidden column's width goes to the description (index 1 of the full list). */
export function visibleWidths(base: readonly number[], keys: readonly (GstColKey | null)[], col: Partial<Record<GstColKey, boolean>>): number[] {
  const out: number[] = [];
  let freed = 0;
  base.forEach((w, i) => {
    const key = keys[i];
    if (key && col[key] === false) freed += w;
    else out.push(w);
  });
  out[1] = (out[1] ?? 0) + freed;
  return out;
}
