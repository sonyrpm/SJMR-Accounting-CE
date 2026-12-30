/**
 * Fix 436: Invoice Design tools, each with its own switch (all off by default, so the screen and every printed
 * invoice stay as before until a switch is turned on).
 * - on      : master switch "Advanced design tools"
 * - home    : Discount, Auto-download PDF and Show Total Row are saved with the Save design button (not at once),
 *             the round-off row name lives here too, and the Place of Supply tick also turns it on under Tax
 * - undo    : Undo / Redo of design changes and "Reset this tab"
 * - presets : named designs saved for the company (apply, copy, rename, delete, export, import)
 */
import { DEFAULT_PRINT_OPTS, type InvoicePrintOpts } from "./invoice-theme.ts";

export type DesignTools = { on: boolean; home: boolean; undo: boolean; presets: boolean };
export const DESIGN_TOOLS_OFF: DesignTools = { on: false, home: false, undo: false, presets: false };

export function parseDesignTools(raw: unknown): DesignTools {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      v = {};
    }
  }
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return { on: o.on === true, home: o.home === true, undo: o.undo === true, presets: o.presets === true };
}

/** A sub-tool works only while the master switch is on. */
export function toolOn(tools: DesignTools, key: Exclude<keyof DesignTools, "on">): boolean {
  return tools.on && tools[key];
}

// ---------------------------------------------------------------- undo

export type DesignSnapshot = { layout: string; values: string };
export const UNDO_LIMIT = 40;

export type History = { past: DesignSnapshot[]; future: DesignSnapshot[] };
export const EMPTY_HISTORY: History = { past: [], future: [] };

/** Remember the state before a change. The same state twice in a row is kept once; the oldest drop out after the limit. */
export function pushHistory(h: History, before: DesignSnapshot, limit = UNDO_LIMIT): History {
  const last = h.past[h.past.length - 1];
  if (last && last.layout === before.layout && last.values === before.values) return { past: h.past, future: [] };
  const past = [...h.past, before];
  while (past.length > limit) past.shift();
  return { past, future: [] };
}

/** Undo: the last remembered state comes back; the current one moves to Redo. Only within the same layout. */
export function undoHistory(h: History, current: DesignSnapshot): { history: History; restore: DesignSnapshot | null } {
  const last = h.past[h.past.length - 1];
  if (!last || last.layout !== current.layout) return { history: h, restore: null };
  return { history: { past: h.past.slice(0, -1), future: [...h.future, current] }, restore: last };
}

export function redoHistory(h: History, current: DesignSnapshot): { history: History; restore: DesignSnapshot | null } {
  const next = h.future[h.future.length - 1];
  if (!next || next.layout !== current.layout) return { history: h, restore: null };
  return { history: { past: [...h.past, current], future: h.future.slice(0, -1) }, restore: next };
}

// ---------------------------------------------------------------- reset a tab

export type DesignTab = "layout" | "header" | "table" | "totals" | "sign" | "page";

/** Which values each tab of Invoice Design shows (print options and the settings columns). Custom style and pictures are never reset. */
export const TAB_OPTS: Record<DesignTab, (keyof InvoicePrintOpts)[]> = {
  layout: [],
  header: ["logo", "companyName", "address", "phone", "email", "showWebsite", "trn", "showPlaceOfSupply", "showDoNo", "showPoNo", "showTime", "showDueDate", "repeatHeader"],
  table: [
    "colSn", "colPartNo", "colQty", "colUnit", "colUnitPrice", "colAmount", "colVatPct", "colVat", "colTotalAmount",
    "headerLabels", "headerWidths", "colOrderOn", "colOrder", "extraColOn", "extraColSource", "fitNumbers", "numberGapPt", "itemFontPt", "expandTable", "expandModern", "maxRows", "minLastRows", "carryForward", "gstHideQtyRate",
  ],
  totals: [
    "showTotalTop", "showSubtotal", "showTaxable", "showVatTotal", "showWords", "totalsFontPt", "terms", "notes", "hideReceivedStamp", "paidStamp",
    "gstTaxDisplay", "gstTaxSummary", "gstShowQr", "gstCopyLabel", "gstDeclaration", "gstCopySet", "gstEwaySheet",
  ],
  sign: ["received", "delivered", "signCompany", "signCustomer", "signText", "custSignText", "signX", "signY", "custSignX", "custSignY", "sigLastOnly", "stampLastOnly"],
  page: ["borderMm", "original", "pageExtras"],
};

export const TAB_COLUMNS: Record<DesignTab, string[]> = {
  layout: ["invoice_lang"],
  header: ["invoice_company_size", "invoice_title_size"],
  table: ["invoice_table_header_color", "invoice_table_header_text", "invoice_header_override", "invoice_header_pt", "invoice_header_pad"],
  totals: [],
  sign: ["stamp_size_pt", "signature_size_pt", "stamp_offset_pt", "signature_offset_pt", "stamp_offset_y_pt", "signature_offset_y_pt", "show_stamp_on_pdf"],
  page: ["invoice_accent", "invoice_top_mm"],
};

/** The values a brand-new design starts with (the same defaults the program uses when nothing is saved). */
export const COLUMN_DEFAULTS: Record<string, unknown> = {
  invoice_lang: "both",
  invoice_company_size: "medium",
  invoice_title_size: "medium",
  invoice_table_header_color: "",
  invoice_table_header_text: "#f4fffe",
  invoice_header_override: false,
  invoice_header_pt: 10,
  invoice_header_pad: 4,
  stamp_size_pt: undefined,
  signature_size_pt: undefined,
  stamp_offset_pt: 0,
  signature_offset_pt: 0,
  stamp_offset_y_pt: 0,
  signature_offset_y_pt: 0,
  show_stamp_on_pdf: true,
  invoice_accent: undefined,
  invoice_top_mm: 0,
};

/**
 * Reset one tab: the tab's print options go back to the program defaults (an option with no default is removed, which
 * is what an untouched design has) and the tab's columns to their defaults. Everything else stays as it is.
 */
export function resetTabValues(tab: DesignTab, current: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...current };
  let opts: Record<string, unknown>;
  try {
    opts = JSON.parse(String(current.invoice_print_opts || "{}")) as Record<string, unknown>;
  } catch {
    opts = {};
  }
  const defaults = DEFAULT_PRINT_OPTS as unknown as Record<string, unknown>;
  for (const key of TAB_OPTS[tab]) {
    if (key in defaults) opts[key] = defaults[key];
    else delete opts[key];
  }
  out.invoice_print_opts = JSON.stringify(opts);
  for (const col of TAB_COLUMNS[tab]) {
    const v = COLUMN_DEFAULTS[col];
    if (v === undefined) delete out[col];
    else out[col] = v;
  }
  return out;
}

// ---------------------------------------------------------------- presets

export type DesignPreset = { id: string; name: string; layout: string; savedAt: string; values: Record<string, unknown> };
export const PRESET_LIMIT = 30;
export const PRESET_NAME_MAX = 60;
/** One preset's values may not be bigger than this (a custom style is the biggest part). */
export const PRESET_VALUES_MAX = 200_000;
const PRESET_FILE_FORMAT = "sjmr-invoice-design-presets";

/** The values a preset may carry: only design values, never pictures or anything else from Settings. */
const PRESET_KEYS = new Set([
  "invoice_text_size", "invoice_company_size", "invoice_title_size", "invoice_accent", "invoice_table_header_color",
  "invoice_table_header_text", "invoice_header_override", "invoice_header_pt", "invoice_header_pad", "invoice_lang",
  "invoice_top_mm", "invoice_print_opts", "invoice_custom_css", "show_stamp_on_pdf", "stamp_size_pt", "signature_size_pt",
  "stamp_offset_pt", "signature_offset_pt", "stamp_offset_y_pt", "signature_offset_y_pt",
]);

export function presetValues(values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (!PRESET_KEYS.has(k)) continue;
    if (v === null || ["string", "number", "boolean"].includes(typeof v)) out[k] = v;
  }
  return out;
}

function cleanName(v: unknown): string {
  const text = Array.from(String(v ?? ""), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("");
  return text.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX);
}

function cleanPreset(p: unknown, layoutOk: (l: string) => boolean): DesignPreset | null {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const o = p as Record<string, unknown>;
  const name = cleanName(o.name);
  const layout = String(o.layout || "");
  if (!name || !layoutOk(layout)) return null;
  const values = presetValues(o.values && typeof o.values === "object" ? (o.values as Record<string, unknown>) : {});
  if (JSON.stringify(values).length > PRESET_VALUES_MAX) return null;
  const id = /^p[0-9a-z]{1,16}$/.test(String(o.id || "")) ? String(o.id) : "";
  const savedAt = typeof o.savedAt === "string" && !Number.isNaN(Date.parse(o.savedAt)) ? o.savedAt : new Date(0).toISOString();
  return { id, name, layout, savedAt, values };
}

/** Saved presets of the company. Damaged rows are left out; ids are unique; at most PRESET_LIMIT. */
export function parsePresets(raw: unknown, layoutOk: (l: string) => boolean = () => true): DesignPreset[] {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = raw.trim() ? JSON.parse(raw) : [];
    } catch {
      v = [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out: DesignPreset[] = [];
  const ids = new Set<string>();
  for (const item of v) {
    const p = cleanPreset(item, layoutOk);
    if (!p) continue;
    if (!p.id || ids.has(p.id)) p.id = newPresetId(ids);
    ids.add(p.id);
    out.push(p);
    if (out.length >= PRESET_LIMIT) break;
  }
  return out;
}

export function newPresetId(taken: Set<string> | string[]): string {
  const set = taken instanceof Set ? taken : new Set(taken);
  for (let i = 1; i < 100_000; i += 1) {
    const id = `p${i.toString(36)}`;
    if (!set.has(id)) return id;
  }
  return `p${Date.now().toString(36)}`;
}

/** A name not used yet: "Blue" -> "Blue (2)". */
export function uniquePresetName(name: string, list: DesignPreset[]): string {
  const base = cleanName(name) || "Design";
  const names = new Set(list.map((p) => p.name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i += 1) {
    const n = cleanName(`${base.slice(0, PRESET_NAME_MAX - 6)} (${i})`);
    if (!names.has(n.toLowerCase())) return n;
  }
  return base;
}

export function addPreset(list: DesignPreset[], name: string, layout: string, values: Record<string, unknown>, now = new Date()): DesignPreset[] {
  if (list.length >= PRESET_LIMIT) throw new Error(`At most ${PRESET_LIMIT} saved designs. Delete one first.`);
  const clean = presetValues(values);
  if (JSON.stringify(clean).length > PRESET_VALUES_MAX) throw new Error("This design is too big to save (its custom style is too long).");
  const id = newPresetId(list.map((p) => p.id));
  return [...list, { id, name: uniquePresetName(name, list), layout, savedAt: now.toISOString(), values: clean }];
}

export function stringifyPresets(list: DesignPreset[]): string {
  return JSON.stringify(list.slice(0, PRESET_LIMIT));
}

/** Export file: the format name and the presets, so another company or PC can import them. */
export function exportPresetsFile(list: DesignPreset[]): string {
  return JSON.stringify({ format: PRESET_FILE_FORMAT, version: 1, presets: list }, null, 2);
}

/** Import a file made by Export. Imported presets get new ids and names that are not taken yet. */
export function importPresetsFile(text: string, existing: DesignPreset[], layoutOk: (l: string) => boolean): { list: DesignPreset[]; added: number; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not a saved-designs file.");
  }
  const o = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  if (o.format !== PRESET_FILE_FORMAT || !Array.isArray(o.presets)) throw new Error("This is not a saved-designs file.");
  let list = existing.slice();
  let added = 0;
  let skipped = 0;
  for (const item of o.presets) {
    const p = cleanPreset(item, layoutOk);
    if (!p || list.length >= PRESET_LIMIT) {
      skipped += 1;
      continue;
    }
    list = addPreset(list, p.name, p.layout, p.values, new Date(p.savedAt));
    added += 1;
  }
  return { list, added, skipped };
}
