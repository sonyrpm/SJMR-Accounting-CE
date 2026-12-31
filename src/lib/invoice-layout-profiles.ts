/**
 * Fix 55 — one saved settings profile per invoice layout.
 * Each layout keeps its own fonts, column widths, header, colours, fields and signature positions.
 * The active layout's values stay in the normal settings columns, so printing reads them exactly as before.
 * Company data (name, logo, stamp/signature images, currency mark, bank details) is shared by all layouts.
 */
import { INVOICE_LAYOUTS, REPLACED_LAYOUTS, asLayout, type InvoiceLayout } from "@/lib/invoice-theme";
import { CUSTOM_CSS_MAX, scopeInvoiceCss } from "@/lib/invoice-css";

export const LAYOUT_PROFILE_KEYS = [
  "invoice_text_size",
  "invoice_company_size",
  "invoice_title_size",
  "invoice_accent",
  "invoice_table_header_color",
  "invoice_table_header_text",
  "invoice_header_override",
  "invoice_header_pt",
  "invoice_header_pad",
  "invoice_lang",
  "invoice_top_mm",
  "invoice_print_opts",
  "invoice_custom_css",
  "show_stamp_on_pdf",
  "stamp_size_pt",
  "signature_size_pt",
  "stamp_offset_pt",
  "signature_offset_pt",
  "stamp_offset_y_pt",
  "signature_offset_y_pt",
] as const;

export type LayoutProfileKey = (typeof LAYOUT_PROFILE_KEYS)[number];
export type LayoutProfile = Partial<Record<LayoutProfileKey, string | number | boolean>>;
export type LayoutProfiles = Partial<Record<InvoiceLayout, LayoutProfile>>;

export const LAYOUT_FILE_KIND = "sjmr-invoice-layout";
/** Saved profiles are small; this cap only stops a damaged value from growing the settings row. */
export const LAYOUT_PROFILES_MAX = 200_000;

function cleanValue(v: unknown): string | number | boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") return v.slice(0, 20_000);
  return undefined;
}

export function cleanProfile(raw: unknown): LayoutProfile {
  const out: LayoutProfile = {};
  if (!raw || typeof raw !== "object") return out;
  const src = raw as Record<string, unknown>;
  for (const key of LAYOUT_PROFILE_KEYS) {
    // Fix 61: the custom style is the one long value; it is checked again where it is saved and drawn.
    const v = key === "invoice_custom_css" ? (typeof src[key] === "string" ? String(src[key]).slice(0, CUSTOM_CSS_MAX) : undefined) : cleanValue(src[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

const VALID_IDS = new Set<string>(INVOICE_LAYOUTS.map((l) => l.id));

export function parseLayoutProfiles(raw: unknown): LayoutProfiles {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }
  const out: LayoutProfiles = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [id, value] of Object.entries(obj as Record<string, unknown>)) {
    // Fix 116: the settings saved for Classic / Compact / Modern move to Trade Compact / Detail / Split (unless that layout already has its own)
    const target = REPLACED_LAYOUTS[id] ?? id;
    if (!VALID_IDS.has(target)) continue;
    if (target !== id && (obj as Record<string, unknown>)[target]) continue;
    const p = cleanProfile(value);
    if (Object.keys(p).length) out[target as InvoiceLayout] = p;
  }
  return out;
}

export function stringifyLayoutProfiles(p: LayoutProfiles): string {
  const text = JSON.stringify(p);
  return text.length > LAYOUT_PROFILES_MAX ? "{}" : text;
}

/** The current design values as one layout's profile. */
export function snapshotProfile(values: Record<string, unknown>): LayoutProfile {
  return cleanProfile(values);
}

/**
 * Fix 90: a layout opened for the first time copies the values on screen, except "Expand item table down to the signature
 * line": that choice belongs to one layout, so a layout that has never been set starts with its default (on).
 */
export function freshLayoutProfile(current: Record<string, unknown>): LayoutProfile {
  const copy = snapshotProfile(current);
  if (copy.invoice_custom_css) copy.invoice_custom_css = ""; // a layout opened for the first time never inherits another layout's custom style
  if (typeof copy.invoice_print_opts === "string" && copy.invoice_print_opts.trim()) {
    try {
      const opts = JSON.parse(copy.invoice_print_opts) as Record<string, unknown>;
      if (opts && typeof opts === "object" && !Array.isArray(opts) && opts.expandTable === false) copy.invoice_print_opts = JSON.stringify({ ...opts, expandTable: true });
    } catch {
      /* a damaged value is left as it is */
    }
  }
  return copy;
}

/**
 * Switching layouts: remember the layout being left, then load the chosen layout's own profile.
 * A layout opened for the first time starts from the current values (nothing changes on screen except the layout).
 */
export function switchLayoutProfile(
  profiles: LayoutProfiles,
  from: InvoiceLayout,
  current: Record<string, unknown>,
  to: InvoiceLayout,
): { profiles: LayoutProfiles; load: LayoutProfile; fresh: boolean } {
  const next: LayoutProfiles = { ...profiles, [from]: snapshotProfile(current) };
  const saved = next[to];
  if (saved && Object.keys(saved).length) return { profiles: next, load: { ...saved }, fresh: false };
  const copy = freshLayoutProfile(current);
  next[to] = copy;
  return { profiles: next, load: { ...copy }, fresh: true };
}

/** File name = the layout name as shown in Invoice design, e.g. "Trade.json", "Standard.json". */
export function layoutFileName(layout: InvoiceLayout) {
  const label = INVOICE_LAYOUTS.find((l) => l.id === layout)?.label || layout;
  return `${label.replace(/[\\/:*?"<>|]+/g, " ").trim()}.json`;
}

/** A layout name from a file: control characters and < > " \\ become spaces; at most 40 characters. */
function plainName(v: unknown) {
  return Array.from(String(v || ""))
    .map((c) => (c.charCodeAt(0) < 32 || '<>"\\'.includes(c) ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/** A downloadable layout file (one layout only). */
export function layoutFileText(layout: InvoiceLayout, profile: LayoutProfile, savedAt = new Date().toISOString(), name = "") {
  const label = plainName(name);
  return JSON.stringify({ kind: LAYOUT_FILE_KIND, version: 1, layout, ...(label ? { name: label } : {}), savedAt, settings: cleanProfile(profile) }, null, 2);
}

export function readLayoutFile(text: string): { layout: InvoiceLayout; profile: LayoutProfile; name?: string } {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(String(text || ""));
  } catch {
    throw new Error("This is not an SJMR layout file.");
  }
  if (!obj || obj.kind !== LAYOUT_FILE_KIND) throw new Error("This is not an SJMR layout file.");
  const id = String(obj.layout || "");
  if (!VALID_IDS.has(id)) throw new Error("This layout file is for a layout this version does not have.");
  const profile = cleanProfile(obj.settings);
  if (!Object.keys(profile).length) throw new Error("The layout file has no settings.");
  const style = scopeInvoiceCss(profile.invoice_custom_css, id);
  if (!style.ok) throw new Error(`The layout file's custom style was refused: ${style.error}`);
  const name = plainName(obj.name);
  return { layout: asLayout(id), profile, ...(name ? { name } : {}) };
}
