/**
 * India GST (P5): the two states a document needs, read from the books.
 *  - a sale: supplier = the company's state (settings.state_code), place of supply = the state chosen on the document;
 *  - a purchase: supplier = the supplier's state, place of supply = the company's state.
 * Only used for a pack whose tax has components; a UAE company never calls it.
 */
import type { Sql } from "@/lib/db";
import { asStr } from "@/lib/app-db";
import { packMeta } from "@/lib/tax/meta";
import { computeDocumentTax } from "@/lib/tax/engine";
import { splitByStateRule, splitLikeLinked } from "@/lib/tax/gst-split";
import { FOREIGN_CODE, normalizeSupplyType } from "@/lib/tax/packs/in/export-supply";
import { gstState } from "@/lib/tax/packs/in/states";
import type { TaxComponentTotal } from "@/lib/tax/types";
import { planGstNote, totalsByComponent, type NoteLine, type NoteMode, type NoteRow } from "@/lib/tax/gst-note";
import { standardTaxRatePct } from "@/lib/tax/accounts";

export const COMPANY_STATE_MISSING = "Set the company's State in Settings, Company before saving GST documents.";
export const PLACE_MISSING = "Choose the State (place of supply) of this document.";
export const SUPPLIER_STATE_MISSING = "Set the State of this supplier (Vendors) or enter their GSTIN before saving this purchase.";

/** True when the open company's tax has components (India GST): documents are worked out by component. */
export function usesComponentTax(regime = ""): boolean {
  try {
    return Boolean(packMeta(regime).components);
  } catch {
    return false;
  }
}

export async function companyStateCode(sql: Sql): Promise<string> {
  const rows = await sql.query<{ state_code: string | null }>("select state_code from settings where id = 'company'").catch(() => []);
  return asStr(rows[0]?.state_code || "").trim();
}

/** GST state code of a place of supply row (its code), "" when the row is missing. */
export async function placeStateCode(sql: Sql, placeId: string): Promise<string> {
  if (!placeId) return "";
  const rows = await sql.query<{ code: string | null }>("select code from places_of_supply where id = $1", [placeId]).catch(() => []);
  return asStr(rows[0]?.code || "").trim();
}

export async function supplierStateCode(sql: Sql, supplierId: string): Promise<string> {
  if (!supplierId) return "";
  const rows = await sql.query<{ code: string | null }>(
    "select p.code from suppliers s join places_of_supply p on p.id = s.place_of_supply_id where s.id = $1",
    [supplierId],
  ).catch(() => []);
  return asStr(rows[0]?.code || "").trim();
}

export type GstStates = { originPlace: string; placeOfSupply: string };

/** The states of a sale: the place id comes from the document (already resolved by the caller). */
export async function saleStates(sql: Sql, placeId: string, forceInter = false): Promise<GstStates> {
  // Fix 102: a supply to an SEZ unit with IGST is always inter-state, even in the company's own state. The engine sees the
  // foreign code as the place, so it charges IGST; the document keeps its real place of supply.
  return { originPlace: await companyStateCode(sql), placeOfSupply: forceInter ? FOREIGN_CODE : await placeStateCode(sql, placeId) };
}

/** True when the invoice is an SEZ supply with IGST (its tax is IGST whatever the place of supply is). */
export async function invoiceForcesInter(sql: Sql, invoiceId: string): Promise<boolean> {
  if (!invoiceId) return false;
  const rows = await sql.query<{ supply_type: string | null }>("select supply_type from invoices where id = $1", [invoiceId]).catch(() => []);
  return normalizeSupplyType(rows[0]?.supply_type) === "SEZ_IGST";
}

/** The states of a purchase. */
export async function purchaseStates(sql: Sql, supplierId: string): Promise<GstStates> {
  return { originPlace: await supplierStateCode(sql, supplierId), placeOfSupply: await companyStateCode(sql) };
}

/** A friendly reason when a taxed document lacks a state; empty when both are present. */
export function missingStateMessage(role: "sale" | "purchase", s: GstStates): string {
  if (role === "sale") return !s.originPlace ? COMPANY_STATE_MISSING : !s.placeOfSupply ? PLACE_MISSING : "";
  return !s.originPlace ? SUPPLIER_STATE_MISSING : !s.placeOfSupply ? COMPANY_STATE_MISSING : "";
}

/**
 * The place of supply a sales document will have when it is saved (the same decision the save makes later:
 * a chosen place, else the stored one, else the customer's, else the default), so its tax can be worked out first.
 */
export async function documentPlaceId(
  sql: Sql,
  table: "invoices" | "proformas" | "quotations" | "credit_notes",
  editId: string,
  data: Record<string, unknown>,
  customerId: string,
): Promise<string> {
  const { resolveInvoicePlaceSave } = await import("@/lib/places");
  const sent = Object.prototype.hasOwnProperty.call(data, "placeOfSupplyId");
  let stored = "";
  if (editId) {
    const rows = await sql.query<{ place_of_supply_id: string | null }>(`select place_of_supply_id from ${table} where id = $1`, [editId]).catch(() => []);
    stored = rows[0]?.place_of_supply_id ? asStr(rows[0].place_of_supply_id) : "";
  }
  let customerPlace = "";
  if (!editId && customerId) {
    const rows = await sql.query<{ place_of_supply_id: string | null }>("select place_of_supply_id from customers where id = $1", [customerId]).catch(() => []);
    customerPlace = rows[0]?.place_of_supply_id ? asStr(rows[0].place_of_supply_id) : "";
  }
  const def = await sql.query<{ id: string }>(
    "select id from places_of_supply where is_default = true and coalesce(is_active, true) = true order by sort_order, name limit 1",
  ).catch(() => []);
  const decision = resolveInvoicePlaceSave({
    isNew: !editId,
    storedId: stored,
    requestedId: sent ? String(data.placeOfSupplyId || "") : "",
    sent,
    customerPlaceId: customerPlace,
    defaultId: def[0] ? asStr(def[0].id) : "",
  });
  return decision.id;
}

/** `opts` for applyLineTaxes of a sales document: undefined for a pack without components (UAE: nothing changes). */
export async function saleTaxOpts(
  sql: Sql,
  table: "invoices" | "proformas" | "quotations",
  editId: string,
  data: Record<string, unknown>,
  customerId: string,
  date: string,
): Promise<{ gst: GstStates & { date: string } } | undefined> {
  if (!usesComponentTax()) return undefined;
  const placeId = await documentPlaceId(sql, table, editId, data, customerId);
  let forced = false;
  if (table === "invoices") {
    forced = Object.prototype.hasOwnProperty.call(data, "supplyType")
      ? normalizeSupplyType(data.supplyType) === "SEZ_IGST"
      : await invoiceForcesInter(sql, editId);
  }
  return { gst: { ...(await saleStates(sql, placeId, forced)), date } };
}

/** The same for a purchase document. */
export async function purchaseTaxOpts(sql: Sql, supplierId: string, date: string): Promise<{ gst: GstStates & { date: string } } | undefined> {
  if (!usesComponentTax()) return undefined;
  return { gst: { ...(await purchaseStates(sql, supplierId)), date } };
}

/**
 * Tax by component of a credit note (sale) or debit note (purchase): the linked document's components in proportion to
 * their amounts. A note with no linked document, or whose document has no tax rows, follows the state rule instead.
 * undefined for a pack without components or a note without tax.
 */
export async function noteTaxSplit(
  sql: Sql,
  input: { side: "sale" | "purchase"; linkedId: string | null; vat: number; placeId?: string; supplierId?: string },
): Promise<TaxComponentTotal[] | undefined> {
  if (!usesComponentTax() || !(input.vat > 0)) return undefined;
  const direction = input.side === "sale" ? "OUTPUT" : "INPUT";
  let parts: { component: string; amount: number }[] = [];
  if (input.linkedId) {
    const rows = await sql.query<{ component: string; amount: number }>(
      "select component, amount from document_tax where doc_type = $1 and doc_id = $2 and line_id is null and direction = $3",
      [input.side === "sale" ? "invoice" : "purchase", input.linkedId, direction],
    ).catch(() => []);
    parts = splitLikeLinked(input.vat, rows.map((r) => ({ component: asStr(r.component), amount: Number(r.amount) })));
  }
  if (!parts.length) {
    const states = input.side === "sale" ? await saleStates(sql, input.placeId || "") : await purchaseStates(sql, input.supplierId || "");
    const why = missingStateMessage(input.side, states);
    if (why) throw new Error(why);
    parts = splitByStateRule(input.vat, states.originPlace === states.placeOfSupply, Boolean(gstState(states.placeOfSupply)?.utgst));
  }
  return parts.map((p) => ({ component: p.component, direction, amount: p.amount }));
}

export type NoteTaxPlan = {
  /** Tax of the note: what the journal posts (per component). */
  vat: number;
  components: TaxComponentTotal[];
  /** Detailed rows to store (one per component and rate); empty with `legacy` = store the components as before. */
  rows: NoteRow[];
  legacy: boolean;
};

/** The lines of a linked invoice / purchase with their stored tax (rate = sum of the line's component rates). */
async function linkedNoteLines(sql: Sql, side: "sale" | "purchase", linkedId: string): Promise<{ lines: NoteLine[]; mode: NoteMode | "" }> {
  const t = side === "sale" ? { items: "invoice_items", fk: "invoice_id", type: "invoice", dir: "OUTPUT" } : { items: "purchase_items", fk: "purchase_id", type: "purchase", dir: "INPUT" };
  const rows = await sql.query<Record<string, unknown>>(
    `select l.id, l.item_id, l.quantity, l.amount, d.component, d.rate, d.taxable, d.amount as tax_amount
     from ${t.items} l left join document_tax d on d.line_id = l.id and d.doc_type = $1 and d.doc_id = l.${t.fk} and d.direction = $2
     where l.${t.fk} = $3 order by l.sort_order, l.id`,
    [t.type, t.dir, linkedId],
  ).catch(() => []);
  const byLine = new Map<string, NoteLine>();
  const comps = new Set<string>();
  for (const r of rows) {
    const id = asStr(r.id);
    let line = byLine.get(id);
    if (!line) {
      line = { invoiceItemId: id, itemId: asStr(r.item_id), quantity: Number(r.quantity) || 0, taxable: Number(r.amount) || 0, tax: 0, ratePct: 0 };
      byLine.set(id, line);
    }
    if (r.component) {
      line.taxable = Number(r.taxable) || 0;
      line.tax = Math.round((line.tax + (Number(r.tax_amount) || 0)) * 100) / 100;
      line.ratePct = Math.round((line.ratePct + (Number(r.rate) || 0)) * 1000) / 1000;
      comps.add(asStr(r.component));
    }
  }
  const mode: NoteMode | "" = comps.has("IGST") ? "inter" : comps.has("UTGST") ? "intra-utgst" : comps.size ? "intra-sgst" : "";
  return { lines: [...byLine.values()], mode };
}

/**
 * India credit / debit note (Fix 89): the tax of the note by rate group, from the linked document's stored line tax (or the
 * returned lines when they are sent). `vat` is the tax already settled for the note; when the plan gives another figure
 * (an old note saved before this rule) the note keeps its tax and is split by component as before.
 * undefined for a pack without components. Called once to learn the tax (no `vat`) and once when saving.
 */
export async function noteTaxPlan(
  sql: Sql,
  input: {
    side: "sale" | "purchase";
    linkedId: string | null;
    amount: number;
    net?: number;
    returned?: { itemId: string; quantity: number; invoiceItemId?: string }[];
    vat?: number;
    placeId?: string;
    supplierId?: string;
  },
): Promise<NoteTaxPlan | undefined> {
  if (!usesComponentTax() || !(input.amount > 0)) return undefined;
  if (input.vat != null && !(input.vat > 0)) return { vat: 0, components: [], rows: [], legacy: false };
  const linked = input.linkedId ? await linkedNoteLines(sql, input.side, input.linkedId) : { lines: [] as NoteLine[], mode: "" as NoteMode | "" };
  let mode = linked.mode;
  if (!mode) {
    const forced = input.side === "sale" && input.linkedId ? await invoiceForcesInter(sql, input.linkedId) : false;
    const states = input.side === "sale" ? await saleStates(sql, input.placeId || "", forced) : await purchaseStates(sql, input.supplierId || "");
    const why = missingStateMessage(input.side, states);
    if (why) throw new Error(why);
    mode = states.originPlace !== states.placeOfSupply ? "inter" : gstState(states.placeOfSupply)?.utgst ? "intra-utgst" : "intra-sgst";
  }
  let defaultPct = standardTaxRatePct();
  if (!linked.lines.length) {
    const def = await sql.query<{ rate: number }>("select rate from tax_rates where coalesce(is_active, true) = true order by is_default desc, name limit 1").catch(() => []);
    if (def[0] && Number.isFinite(Number(def[0].rate))) defaultPct = Number(def[0].rate);
  }
  const plan = planGstNote({ amount: input.amount, net: input.net, side: input.side, mode, linkedLines: linked.lines.filter((l) => l.taxable > 0 || l.tax > 0), returned: input.returned, defaultRatePct: defaultPct });
  if (input.vat == null || Math.abs(plan.vat - input.vat) < 0.0001) {
    return { vat: plan.vat, components: totalsByComponent(plan.rows) as TaxComponentTotal[], rows: plan.rows, legacy: false };
  }
  // an older note: its tax stays; the components follow the linked document as before
  const components = await noteTaxSplit(sql, { side: input.side, linkedId: input.linkedId, vat: input.vat, placeId: input.placeId, supplierId: input.supplierId });
  return { vat: input.vat, components: components || [], rows: [], legacy: true };
}

/**
 * The components of a stored sales document (a proforma being converted): worked out again from its lines with the same
 * engine, and checked against the tax the proforma stored.
 */
export async function storedSaleSplit(
  sql: Sql,
  input: { placeId: string; date: string; kind: string; discount: number; lines: { amount: number; ratePct: number }[]; storedVat: number },
): Promise<TaxComponentTotal[] | undefined> {
  if (!usesComponentTax()) return undefined;
  const states = await saleStates(sql, input.placeId);
  const taxed = input.kind === "STANDARD" && input.lines.some((l) => l.ratePct > 0);
  if (taxed) {
    const why = missingStateMessage("sale", states);
    if (why) throw new Error(why);
  }
  const result = computeDocumentTax({
    regime: "", docType: "invoice", role: "sale", date: input.date, kind: input.kind, discount: input.discount,
    lines: input.lines, placeOfSupply: states.placeOfSupply, originPlace: states.originPlace,
  });
  if (Math.abs(result.taxTotal - input.storedVat) > 0.005) {
    throw new Error("The tax stored on this document does not match the GST worked out from its lines. Open it, save it again, then retry. Nothing was saved.");
  }
  return result.components;
}

/** The place of supply already stored on a document row. */
export async function storedPlaceId(sql: Sql, table: "invoices" | "proformas" | "quotations" | "credit_notes", id: string): Promise<string> {
  const rows = await sql.query<{ place_of_supply_id: string | null }>(`select place_of_supply_id from ${table} where id = $1`, [id]).catch(() => []);
  return rows[0]?.place_of_supply_id ? asStr(rows[0].place_of_supply_id) : "";
}

/** A note's place: the one stored on it, else the customer's, else the company default. */
export async function notePlaceId(sql: Sql, table: "credit_notes", id: string, customerId: string): Promise<string> {
  const stored = await storedPlaceId(sql, table, id);
  if (stored) return stored;
  const cust = await sql.query<{ place_of_supply_id: string | null }>("select place_of_supply_id from customers where id = $1", [customerId]).catch(() => []);
  if (cust[0]?.place_of_supply_id) return asStr(cust[0].place_of_supply_id);
  const def = await sql.query<{ id: string }>("select id from places_of_supply where is_default = true and coalesce(is_active, true) = true order by sort_order limit 1").catch(() => []);
  return def[0] ? asStr(def[0].id) : "";
}

/** Tax summary lines of a saved sales invoice ("CGST 9%", "SGST 9%" ...) and the HSN / SAC of its items, for the print. */
export async function gstPrintExtras(
  sql: Sql,
  invoiceId: string,
  itemIds: Array<string | null>,
): Promise<{
  taxLines: { label: string; amount: number }[];
  hsnByItem: Record<string, string>;
  /** Stored tax of each invoice line by component, keyed by invoice_items.id (for the tax summary by HSN / rate). */
  partsByLine: Record<string, { component: string; rate: number | null; taxable: number; amount: number }[]>;
  /** State code of the place of supply ("24"). */
  placeCode: string;
}> {
  const rows = await sql.query<{ component: string; rate: number | null; amount: number }>(
    "select component, rate, amount from document_tax where doc_type = 'invoice' and doc_id = $1 and line_id is null and direction = 'OUTPUT' order by component",
    [invoiceId],
  ).catch(() => []);
  const order = ["CGST", "SGST", "UTGST", "IGST"];
  const taxLines = rows
    .filter((r) => Number(r.amount) > 0)
    .sort((a, b) => order.indexOf(asStr(a.component)) - order.indexOf(asStr(b.component)))
    .map((r) => {
      const rate = r.rate == null ? "" : ` ${Math.round(Number(r.rate) * 100) / 100}%`;
      return { label: `${asStr(r.component)}${rate}`, amount: Number(r.amount) };
    });
  const ids = [...new Set(itemIds.filter((x): x is string => Boolean(x)))];
  const hsnByItem: Record<string, string> = {};
  if (ids.length) {
    const found = await sql.query<{ id: string; hsn_code: string | null }>("select id, hsn_code from items where id = any($1)", [ids]).catch(() => []);
    for (const r of found) if (r.hsn_code) hsnByItem[asStr(r.id)] = asStr(r.hsn_code);
  }
  const partRows = await sql.query<{ line_id: string; component: string; rate: number | null; taxable: number | null; amount: number }>(
    "select line_id, component, rate, taxable, amount from document_tax where doc_type = 'invoice' and doc_id = $1 and line_id is not null and direction = 'OUTPUT'",
    [invoiceId],
  ).catch(() => []);
  const partsByLine: Record<string, { component: string; rate: number | null; taxable: number; amount: number }[]> = {};
  for (const r of partRows) {
    const key = asStr(r.line_id);
    (partsByLine[key] ||= []).push({ component: asStr(r.component), rate: r.rate == null ? null : Number(r.rate), taxable: Number(r.taxable || 0), amount: Number(r.amount || 0) });
  }
  const place = await sql.query<{ code: string | null }>(
    "select p.code from invoices i join places_of_supply p on p.id = i.place_of_supply_id where i.id = $1",
    [invoiceId],
  ).catch(() => []);
  return { taxLines, hsnByItem, partsByLine, placeCode: place[0]?.code ? asStr(place[0].code) : "" };
}
