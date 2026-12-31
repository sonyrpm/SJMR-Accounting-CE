/**
 * Fix 357: the extra fields of an India GST tax invoice that the core invoice does not hold: ship-to (consignee), transport,
 * e-way bill and the e-invoice portal answer (IRN, Ack No, Ack Date, signed QR). Plain data rules, no database and no React.
 * They never change a figure of the invoice.
 */
export const GST_EXTRA_KEYS = [
  "shipName", "shipAddress", "shipGstin", "shipState",
  "dispatchDocNo", "dispatchedThrough", "destination", "lrNo", "vehicleNo", "deliveryTerms", "deliveryNoteDate",
  "eWayNo", "eWayDate", "eWayValidTill", "eWayDistance", "eWayMode", "eWayGenerated",
  "irn", "ackNo", "ackDate", "signedQr",
] as const;
export type GstExtraKey = (typeof GST_EXTRA_KEYS)[number];
export type GstExtra = Record<GstExtraKey, string>;

const MAX: Record<GstExtraKey, number> = {
  shipName: 120, shipAddress: 300, shipGstin: 15, shipState: 60,
  dispatchDocNo: 40, dispatchedThrough: 60, destination: 60, lrNo: 40, vehicleNo: 20, deliveryTerms: 120, deliveryNoteDate: 10,
  eWayNo: 12, eWayDate: 10, eWayValidTill: 30, eWayDistance: 5, eWayMode: 1, eWayGenerated: 30,
  irn: 64, ackNo: 20, ackDate: 10, signedQr: 4000,
};

export const emptyGstExtra = (): GstExtra => Object.fromEntries(GST_EXTRA_KEYS.map((k) => [k, ""])) as GstExtra;

/** Keeps only known fields, trimmed and cut to length (control characters removed; line breaks kept in the address). */
export function normalizeGstExtra(raw: unknown): GstExtra {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = emptyGstExtra();
  for (const k of GST_EXTRA_KEYS) {
    const v = src[k];
    if (typeof v !== "string" && typeof v !== "number") continue;
    // control characters out (tab, line feed and carriage return are handled below)
    let t = Array.from(String(v)).filter((ch) => { const c = ch.charCodeAt(0); return c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127); }).join("");
    if (k !== "shipAddress") t = t.replace(/[\r\n]+/g, " ");
    out[k] = t.trim().slice(0, MAX[k]);
  }
  if (out.vehicleNo) out.vehicleNo = out.vehicleNo.toUpperCase().replace(/\s+/g, "");
  if (out.shipGstin) out.shipGstin = out.shipGstin.toUpperCase().replace(/\s+/g, "");
  if (out.irn) out.irn = out.irn.toLowerCase().replace(/\s+/g, "");
  return out;
}

export const hasGstExtra = (x: Partial<GstExtra> | null | undefined): boolean => Boolean(x) && GST_EXTRA_KEYS.some((k) => Boolean(String(x?.[k] || "").trim()));
export const hasShipTo = (x: Partial<GstExtra> | null | undefined): boolean => Boolean(String(x?.shipName || "").trim() || String(x?.shipAddress || "").trim());
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A plain-words problem with the fields, or "". Empty fields are always fine. */
export function gstExtraProblem(x: GstExtra): string {
  if (x.shipGstin && !/^\d{2}[A-Z0-9]{10}\d[A-Z0-9][A-Z0-9]$/.test(x.shipGstin)) return "Ship-to GSTIN is not in the GSTIN format (15 characters).";
  if (x.eWayNo && !/^\d{12}$/.test(x.eWayNo)) return "The e-way bill number is 12 digits.";
  if (x.irn && !/^[0-9a-f]{64}$/.test(x.irn)) return "The IRN is 64 letters and digits (0-9, a-f). Paste it exactly as the portal shows it.";
  for (const [k, label] of [["eWayDate", "e-way bill date"], ["ackDate", "Ack date"], ["deliveryNoteDate", "delivery note date"]] as const) {
    if (x[k] && !DATE.test(x[k])) return `The ${label} must be a date.`;
  }
  if (x.vehicleNo && !/^[A-Z0-9-]{4,20}$/.test(x.vehicleNo)) return "The vehicle number can have only letters, digits and a dash.";
  return "";
}

/** The e-invoice must be reported within 30 days of the invoice date (companies with e-invoicing on). Days old, or 0. */
export function daysOverdueForEInvoice(invoiceDate: string, today: string, limit = 30): number {
  if (!DATE.test(invoiceDate) || !DATE.test(today)) return 0;
  const days = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${invoiceDate}T00:00:00Z`)) / 86400000);
  return days > limit ? days : 0;
}

/** The copy labels of a printed set (Standard style). */
export const GST_COPY_SETS = {
  single: [],
  two: ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER"],
  three: ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER"],
} as const;
export type GstCopySet = keyof typeof GST_COPY_SETS;
export const asCopySet = (v: unknown): GstCopySet => (v === "two" || v === "three" ? v : "single");

/** The minimum HSN / SAC digits the company chose (0 = the old rule). Returns a problem text or "". */
export function hsnDigitsProblem(code: string, min: number): string {
  if (!min || !code) return "";
  return code.length < min ? `HSN / SAC must have at least ${min} digits for this company (Settings > Tax).` : "";
}
