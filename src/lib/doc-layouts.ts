// Fix 441: a separate invoice design per document type. With the switch on, a document type may print with another layout
// than the tax invoice; that layout prints with its own saved settings (the profile kept in Invoice Design for each layout).
// Off, or "Same as the tax invoice" = every document prints as before.
import { layoutAllowed, type InvoiceLayout, INVOICE_LAYOUTS } from "./invoice-theme.ts";
import { parseLayoutProfiles } from "./invoice-layout-profiles.ts";
import { parseVoucherDesign, type VoucherDesign } from "./voucher-design.ts";
import type { Setting } from "./types.ts";

export const DOC_LAYOUT_KINDS = [
  { id: "quotation", label: "Quotation" },
  { id: "proforma", label: "Proforma invoice" },
  { id: "credit-note", label: "Credit note" },
  { id: "debit-note", label: "Debit note" },
  { id: "delivery-note", label: "Delivery note" },
  { id: "purchase-order", label: "Purchase order" },
  { id: "purchase", label: "Purchase bill" },
] as const;

export type DocLayoutKind = (typeof DOC_LAYOUT_KINDS)[number]["id"];
export const VOUCHER_LAYOUT_KINDS = [
  { id: "receipt", label: "Receipt Voucher (RV)" },
  { id: "payment", label: "Payment Voucher (PV)" },
] as const;
export type VoucherLayoutKind = (typeof VOUCHER_LAYOUT_KINDS)[number]["id"];
export type DocLayouts = {
  on: boolean;
  map: Partial<Record<DocLayoutKind, InvoiceLayout>>;
  minimalVouchers?: Partial<Record<VoucherLayoutKind, boolean>>;
  vouchers?: Partial<Record<VoucherLayoutKind, VoucherDesign>>;
};

export type VoucherLayoutDraft = { design: VoucherDesign | undefined; minimal: boolean };

export function withVoucherLayout(layouts: DocLayouts, kind: VoucherLayoutKind, draft: VoucherLayoutDraft): DocLayouts {
  return {
    ...layouts,
    minimalVouchers: { ...layouts.minimalVouchers, [kind]: draft.minimal },
    vouchers: { ...layouts.vouchers, [kind]: draft.design },
  };
}

export const DOC_LAYOUTS_OFF: DocLayouts = { on: false, map: {} };

const LAYOUT_IDS = new Set<string>(INVOICE_LAYOUTS.map((l) => l.id));

export function parseDocLayouts(raw: unknown): DocLayouts {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return { on: false, map: {} };
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { on: false, map: {} };
  const r = obj as Record<string, unknown>;
  const map: DocLayouts["map"] = {};
  const src = r.map && typeof r.map === "object" && !Array.isArray(r.map) ? (r.map as Record<string, unknown>) : {};
  for (const k of DOC_LAYOUT_KINDS) {
    const v = String(src[k.id] ?? "");
    if (LAYOUT_IDS.has(v)) map[k.id] = v as InvoiceLayout;
  }
  const minimalVouchers: NonNullable<DocLayouts["minimalVouchers"]> = {};
  if (r.minimalVouchers && typeof r.minimalVouchers === "object") {
    const values = r.minimalVouchers as Record<string, unknown>;
    for (const { id } of VOUCHER_LAYOUT_KINDS) {
      if (values[id] === true) minimalVouchers[id] = true;
    }
  }
  const vouchers: NonNullable<DocLayouts["vouchers"]> = {};
  if (r.vouchers && typeof r.vouchers === "object") {
    const values = r.vouchers as Record<string, unknown>;
    for (const { id } of VOUCHER_LAYOUT_KINDS) {
      if (values[id] && typeof values[id] === "object") vouchers[id] = parseVoucherDesign(values[id]);
    }
  }
  return {
    on: r.on === true, map,
    ...(Object.keys(minimalVouchers).length ? { minimalVouchers } : {}),
    ...(Object.keys(vouchers).length ? { vouchers } : {}),
  };
}

export function stringifyDocLayouts(x: DocLayouts): string {
  return JSON.stringify(parseDocLayouts(x));
}

/** The layout a document type prints with, or null = the tax invoice's design (as before). */
export function docLayoutFor(kind: string, settings: Pick<Setting, "invoice_doc_layouts" | "invoice_design" | "tax_regime">, india: boolean): InvoiceLayout | null {
  const x = parseDocLayouts(settings.invoice_doc_layouts);
  if (!x.on) return null;
  const chosen = x.map[kind as DocLayoutKind];
  if (!chosen || chosen === settings.invoice_design) return null;
  // a layout of another country's kind is never used (the books keep their own country's layouts)
  return layoutAllowed(chosen, india, String(settings.tax_regime || "").toUpperCase() === "GEN") ? chosen : null;
}

/**
 * The settings a document prints with: the chosen layout and that layout's own saved design values on top of the company's
 * settings. The company data (name, logo, stamp, bank details ...) is not part of a layout profile, so it stays the same.
 */
export function settingsForKind(kind: string, settings: Setting, india: boolean): Setting {
  const layout = docLayoutFor(kind, settings, india);
  if (!layout) return settings;
  const profile = parseLayoutProfiles(settings.invoice_layout_profiles)[layout] || {};
  return { ...settings, ...(profile as Partial<Setting>), invoice_design: layout };
}

/** Apply only the settings changed by this editor. A voucher design is edited as one unit. */
export function mergeDocLayoutChanges(base: unknown, current: unknown, incoming: unknown): string {
  const original = parseDocLayouts(base);
  const next = parseDocLayouts(incoming);
  const out = parseDocLayouts(current);
  const didChange = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const conflict = (label: string) => new Error(`${label} was changed in another window. Reload Invoice Design and review the current settings.`);
  if (original.on !== next.on) {
    if (out.on !== original.on && out.on !== next.on) throw conflict("Document layout settings");
    out.on = next.on;
  }
  for (const { id, label } of DOC_LAYOUT_KINDS) {
    if (!didChange(original.map[id], next.map[id])) continue;
    if (didChange(out.map[id], original.map[id]) && didChange(out.map[id], next.map[id])) throw conflict(label);
    out.map[id] = next.map[id];
  }
  out.minimalVouchers ??= {};
  out.vouchers ??= {};
  for (const { id, label } of VOUCHER_LAYOUT_KINDS) {
    const before = original.minimalVouchers?.[id];
    const target = next.minimalVouchers?.[id];
    if (didChange(before, target)) {
      if (didChange(out.minimalVouchers[id], before) && didChange(out.minimalVouchers[id], target)) throw conflict(label);
      out.minimalVouchers[id] = target;
    }
    const beforeDesign = original.vouchers?.[id];
    const targetDesign = next.vouchers?.[id];
    if (didChange(beforeDesign, targetDesign)) {
      if (didChange(out.vouchers[id], beforeDesign) && didChange(out.vouchers[id], targetDesign)) throw conflict(label);
      out.vouchers[id] = targetDesign;
    }
  }
  return stringifyDocLayouts(out);
}
