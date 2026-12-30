/**
 * Fix 276: bulk edit of items. Pure rules (no database, no screen): what a bulk edit may change, how a new price is worked out, and what
 * happens to every selected row. The same code makes the preview and the real save, so the screen never promises more than the save does.
 *
 * A bulk edit changes ONLY the fields that were ticked. Unit, cost, code, item type and stock quantity are never part of it (they have
 * stock history rules). A row is changed completely or not at all: one refused field refuses the row, and the row stays as it was.
 */
import { money } from "./money.ts";

export const BULK_MAX_ROWS = 2000;

export type PriceMode = "set" | "increase" | "decrease" | "add";
export type ItemBulkSpec = {
  /** HS / HSN / service code (only where the company uses one) */
  hs?: string;
  categoryId?: string;
  price?: { mode: PriceMode; value: number };
  minStock?: number;
  active?: boolean;
};

export type ItemFieldKey = "hs" | "category" | "price" | "minStock" | "active";

/** The item as read from the books, for the plan. */
export type BulkItemRow = {
  id: string;
  code: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitPrice: number;
  minStock: number;
  active: boolean;
  isService: boolean;
  hs: string;
};

/** What the company's tax rules say about a code for one item: the stored form, or the reason it is refused. */
export type HsCheck = (row: { isService: boolean }, raw: string) => { ok: true; code: string } | { ok: false; reason: string };

export type BulkCtx = {
  /** "" = the company does not use an item tax code, so the field is not offered */
  hsLabel: string;
  checkHs: HsCheck;
  categories: Map<string, { name: string }>;
};

export type FieldChange = { field: ItemFieldKey; label: string; before: string; after: string };
export type RowPlan = {
  id: string;
  code: string;
  name: string;
  status: "change" | "same" | "refused";
  reason: string;
  changes: FieldChange[];
  /** the new values to write (only the fields that change) and the values they replace (for Undo) */
  after: Partial<Record<"hsn_code" | "category_id" | "unit_price" | "min_stock" | "is_active", string | number | boolean>>;
  before: Partial<Record<"hsn_code" | "category_id" | "unit_price" | "min_stock" | "is_active", string | number | boolean>>;
};

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const compactCode = (s: string) => String(s || "").replace(/\s+/g, "");

export function hasPriceOrStatus(spec: ItemBulkSpec): boolean {
  return Boolean(spec.price) || typeof spec.active === "boolean";
}

/** Checks what came from the screen. Returns the clean spec or one plain sentence. */
export function normalizeItemSpec(raw: unknown, opts: { hsAvailable: boolean }): { ok: true; spec: ItemBulkSpec } | { ok: false; error: string } {
  const read = readSpec(raw, opts);
  if (!read.ok) return read;
  if (!Object.keys(read.spec).length) return { ok: false, error: "Tick at least one field to change." };
  return read;
}

/** One item's own values (the "enter each one separately" table). An empty entry is allowed: that item stays as it is. */
export function normalizeRowSpec(raw: unknown, opts: { hsAvailable: boolean }): { ok: true; spec: ItemBulkSpec } | { ok: false; error: string } {
  return readSpec(raw, opts);
}

function readSpec(raw: unknown, opts: { hsAvailable: boolean }): { ok: true; spec: ItemBulkSpec } | { ok: false; error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const spec: ItemBulkSpec = {};
  if ("hs" in r && r.hs !== undefined) {
    if (!opts.hsAvailable) return { ok: false, error: "This company does not use an item tax code (HS code) yet. Turn e-invoicing on first, or leave this field unticked." };
    const hs = String(r.hs ?? "").trim();
    if (!hs) return { ok: false, error: "Enter the HS code to set, or untick that field." };
    if (hs.length > 40) return { ok: false, error: "The HS code is too long." };
    spec.hs = hs;
  }
  if ("categoryId" in r && r.categoryId !== undefined) {
    const id = String(r.categoryId ?? "").trim();
    if (!id) return { ok: false, error: "Choose the category to move the items to, or untick that field." };
    spec.categoryId = id;
  }
  if ("price" in r && r.price !== undefined) {
    const p = (r.price && typeof r.price === "object" ? r.price : {}) as Record<string, unknown>;
    const mode = String(p.mode || "") as PriceMode;
    const value = typeof p.value === "number" ? p.value : Number.NaN; // a missing or text value is never read as 0
    if (!["set", "increase", "decrease", "add"].includes(mode)) return { ok: false, error: "Choose how the selling price changes." };
    if (!finite(value)) return { ok: false, error: "Enter a number for the selling price change." };
    if (mode === "set" && (value < 0 || value > 1e9)) return { ok: false, error: "The new selling price must be 0 or more." };
    if (mode === "increase" && (value <= 0 || value > 1000)) return { ok: false, error: "The increase must be more than 0% and at most 1000%." };
    if (mode === "decrease" && (value <= 0 || value >= 100)) return { ok: false, error: "The decrease must be more than 0% and less than 100%." };
    if (mode === "add" && (value === 0 || Math.abs(value) > 1e9)) return { ok: false, error: "Enter an amount to add (it can be negative)." };
    spec.price = { mode, value };
  }
  if ("minStock" in r && r.minStock !== undefined) {
    const v = typeof r.minStock === "number" ? r.minStock : Number.NaN;
    if (!finite(v) || v < 0 || v > 1e9) return { ok: false, error: "Minimum stock must be 0 or more." };
    spec.minStock = v;
  }
  if ("active" in r && r.active !== undefined) {
    if (typeof r.active !== "boolean") return { ok: false, error: "Choose Active or Inactive." };
    spec.active = r.active;
  }
  return { ok: true, spec };
}

/** The new selling price, or null when the rule cannot give a valid one. Computed results follow the company's decimals. */
export function newPrice(current: number, price: { mode: PriceMode; value: number }): number | null {
  let v: number;
  if (price.mode === "set") v = Math.round(price.value * 10000) / 10000;
  else if (price.mode === "increase") v = money(current * (1 + price.value / 100));
  else if (price.mode === "decrease") v = money(current * (1 - price.value / 100));
  else v = money(current + price.value);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

const showPrice = (n: number) => (Math.round(n * 10000) / 10000).toFixed(2).replace(/(\.\d\d)0+$/, "$1");

/** One spec for every row, or a function giving each row its own spec (or the reason that row's entry is refused). */
export type SpecSource = ItemBulkSpec | ((row: BulkItemRow) => ItemBulkSpec | { error: string });

export function planItems(rows: BulkItemRow[], source: SpecSource, ctx: BulkCtx): RowPlan[] {
  return rows.map((row): RowPlan => {
    const got = typeof source === "function" ? source(row) : source;
    const plan: RowPlan = { id: row.id, code: row.code, name: row.name, status: "same", reason: "", changes: [], after: {}, before: {} };
    const refuse = (reason: string): RowPlan => ({ ...plan, status: "refused", reason, changes: [], after: {}, before: {} });
    if ("error" in got) return refuse(got.error);
    const spec = got;
    const wantedCategory = spec.categoryId ? ctx.categories.get(spec.categoryId) : undefined;
    if (spec.hs !== undefined) {
      const checked = ctx.checkHs({ isService: row.isService }, spec.hs);
      if (!checked.ok) return refuse(checked.reason);
      if (compactCode(checked.code) !== compactCode(row.hs)) {
        plan.changes.push({ field: "hs", label: ctx.hsLabel || "HS code", before: row.hs || "—", after: checked.code });
        plan.after.hsn_code = checked.code;
        plan.before.hsn_code = row.hs;
      }
    }
    if (spec.categoryId !== undefined) {
      if (!wantedCategory) return refuse("The category is not available.");
      if (spec.categoryId !== row.categoryId) {
        plan.changes.push({ field: "category", label: "Category", before: row.categoryName || "—", after: wantedCategory.name });
        plan.after.category_id = spec.categoryId;
        plan.before.category_id = row.categoryId;
      }
    }
    if (spec.price) {
      const next = newPrice(row.unitPrice, spec.price);
      if (next === null) return refuse(`The new selling price would be below 0 (now ${showPrice(row.unitPrice)}).`);
      if (!same(next, row.unitPrice)) {
        plan.changes.push({ field: "price", label: "Selling price", before: showPrice(row.unitPrice), after: showPrice(next) });
        plan.after.unit_price = next;
        plan.before.unit_price = row.unitPrice;
      }
    }
    if (spec.minStock !== undefined && !same(spec.minStock, row.minStock)) {
      plan.changes.push({ field: "minStock", label: "Minimum stock", before: String(row.minStock), after: String(spec.minStock) });
      plan.after.min_stock = spec.minStock;
      plan.before.min_stock = row.minStock;
    }
    if (spec.active !== undefined && spec.active !== row.active) {
      plan.changes.push({ field: "active", label: "Status", before: row.active ? "Active" : "Inactive", after: spec.active ? "Active" : "Inactive" });
      plan.after.is_active = spec.active;
      plan.before.is_active = row.active;
    }
    plan.status = plan.changes.length ? "change" : "same";
    return plan;
  });
}

export function summarizePlan(plans: RowPlan[]) {
  return {
    total: plans.length,
    change: plans.filter((p) => p.status === "change").length,
    same: plans.filter((p) => p.status === "same").length,
    refused: plans.filter((p) => p.status === "refused").length,
  };
}

/** A per-item entry is stored as { perRow: true, fields: [...] }: the fields that had a value on at least one row. */
export type StoredSpec = ItemBulkSpec | { perRow: true; fields: ItemFieldKey[] };

export function rowSpecFields(specs: ItemBulkSpec[]): ItemFieldKey[] {
  const out = new Set<ItemFieldKey>();
  for (const s of specs) {
    if (s.hs !== undefined) out.add("hs");
    if (s.categoryId !== undefined) out.add("category");
    if (s.price) out.add("price");
    if (s.minStock !== undefined) out.add("minStock");
    if (typeof s.active === "boolean") out.add("active");
  }
  return [...out];
}

/** Does this stored bulk edit (shared values or per item) change a selling price or a status? Those ask the Hi-Sec PIN. */
export function storedSpecNeedsPin(spec: unknown): boolean {
  const s = (spec && typeof spec === "object" ? spec : {}) as Record<string, unknown>;
  if (s.perRow === true) return Array.isArray(s.fields) && (s.fields.includes("price") || s.fields.includes("active"));
  return hasPriceOrStatus(s as ItemBulkSpec);
}

const FIELD_WORDS: Record<ItemFieldKey, string> = { hs: "", category: "category", price: "selling price", minStock: "minimum stock", active: "status" };

/** One line for the history list: what was changed. */
export function describeItemSpec(spec: StoredSpec, hsLabel: string, categoryName = ""): string {
  if ("perRow" in spec) return `each item its own: ${spec.fields.map((f) => (f === "hs" ? (hsLabel || "HS code") : FIELD_WORDS[f])).join(", ")}`;
  const parts: string[] = [];
  if (spec.hs !== undefined) parts.push(`${hsLabel || "HS code"} ${spec.hs}`);
  if (spec.categoryId !== undefined) parts.push(`category ${categoryName || spec.categoryId}`);
  if (spec.price) {
    const p = spec.price;
    parts.push(p.mode === "set" ? `price ${p.value}` : p.mode === "increase" ? `price +${p.value}%` : p.mode === "decrease" ? `price -${p.value}%` : `price ${p.value >= 0 ? "+" : ""}${p.value}`);
  }
  if (spec.minStock !== undefined) parts.push(`minimum stock ${spec.minStock}`);
  if (spec.active !== undefined) parts.push(spec.active ? "set Active" : "set Inactive");
  return parts.join(", ");
}

/** The fingerprint of the fields a bulk edit can change: a row that changed between the preview and the save is refused. */
export function rowToken(row: BulkItemRow): string {
  return JSON.stringify([row.hs, row.categoryId, Math.round(row.unitPrice * 1e6), Math.round(row.minStock * 1e6), row.active, row.isService]);
}

export type UndoRowResult = { ok: true } | { ok: false; reason: string };

/** Undo puts the old values back only when the row still has the values the bulk edit wrote. */
export function canUndoRow(current: BulkItemRow, wrote: RowPlan["after"]): UndoRowResult {
  if ("hsn_code" in wrote && compactCode(current.hs) !== compactCode(String(wrote.hsn_code ?? ""))) return { ok: false, reason: "The HS code was edited again after the bulk edit." };
  if ("category_id" in wrote && current.categoryId !== String(wrote.category_id ?? "")) return { ok: false, reason: "The category was changed again after the bulk edit." };
  if ("unit_price" in wrote && !same(current.unitPrice, Number(wrote.unit_price))) return { ok: false, reason: "The selling price was changed again after the bulk edit." };
  if ("min_stock" in wrote && !same(current.minStock, Number(wrote.min_stock))) return { ok: false, reason: "The minimum stock was changed again after the bulk edit." };
  if ("is_active" in wrote && current.active !== Boolean(wrote.is_active)) return { ok: false, reason: "The status was changed again after the bulk edit." };
  return { ok: true };
}

/** Splits a list into chunks (one SQL statement each). */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
