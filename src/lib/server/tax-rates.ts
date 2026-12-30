import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import type { Sql } from "@/lib/db";
import { historicalVatKind, taxDeleteMessage, validateTaxRate } from "@/lib/tax-rates";
import { kindForRate, legacyTaxRateId } from "@/lib/tax-options";
import { ensureTaxRates } from "@/lib/tax-schema";
import { rateDocuments } from "@/lib/general-tax-setup";
import { getSettings } from "./helpers";
import { standardTaxRatePct } from "@/lib/tax/accounts";
import { activeRegime, generalTax, noTaxCompany } from "@/lib/tax/meta";
import { checkTaxCode, kindForCategory, taxCodeOf, taxCodeProblem, type TaxCodeFields, type TaxCodeRow } from "@/lib/tax-code";

export type TaxRateRow = {
  id: string;
  name: string;
  rate: number;
  type: string;
  isDefault: boolean;
  isActive: boolean;
} & TaxCodeFields;

function mapRate(row: Record<string, unknown>): TaxRateRow {
  return {
    id: asStr(row.id),
    name: asStr(row.name),
    rate: asNum(row.rate),
    type: asStr(row.type) || "Other",
    isDefault: asBool(row.is_default),
    isActive: row.is_active == null ? true : asBool(row.is_active),
    // Fix 646: tax code fields (defaults for rows saved before)
    ...taxCodeOf(row),
  };
}

/** Fix 646: the kind of a General company's tax code (zero-rated, exempt / out of scope) from its category. */
async function generalKind(sql: Sql, id: string): Promise<"STANDARD" | "ZERO" | "EXEMPT" | null> {
  if (activeRegime() !== "GEN" || !id) return null;
  const rows = await sql.query<Record<string, unknown>>("select * from tax_rates where id = $1", [id]).catch(() => []);
  return rows[0] ? kindForCategory(taxCodeOf(rows[0]).category) : null;
}

/**
 * Fix 650: a General company's line takes its tax code in this order: chosen by hand on the line, else the customer's / vendor's
 * default, else the item's default, else the document's code (the company default). Lines chosen by hand are left alone.
 * Returns each line's source (manual, party, item, document) for the screen.
 */
export async function applyTaxDefaults(
  sql: Sql,
  side: "sales" | "purchases",
  partyId: string,
  items: Array<{ itemId?: string | null; taxRateId?: string | null }>,
): Promise<Array<"manual" | "party" | "item" | "document">> {
  if (activeRegime() !== "GEN") return items.map((it) => (it.taxRateId ? "manual" : "document"));
  const partyTable = side === "sales" ? "customers" : "suppliers";
  const party = partyId
    ? String((await sql.query<{ d: string | null }>(`select to_jsonb(p) ->> 'default_tax_rate_id' as d from ${partyTable} p where id = $1`, [partyId]).catch(() => []))[0]?.d || "")
    : "";
  const itemIds = [...new Set(items.map((it) => String(it.itemId || "")).filter(Boolean))];
  const itemDefaults = new Map<string, string>();
  if (itemIds.length) {
    const rows = await sql.query<{ id: string; d: string | null }>("select id, to_jsonb(i) ->> 'default_tax_rate_id' as d from items i where id = any($1::text[])", [itemIds]).catch(() => []);
    for (const r of rows) if (r.d) itemDefaults.set(String(r.id), String(r.d));
  }
  const active = new Set((await sql.query<{ id: string }>("select id from tax_rates where coalesce(is_active, true) = true").catch(() => [])).map((r) => String(r.id)));
  return items.map((it) => {
    if (it.taxRateId) return "manual";
    if (party && active.has(party)) { it.taxRateId = party; return "party"; }
    const own = it.itemId ? itemDefaults.get(String(it.itemId)) : "";
    if (own && active.has(own)) { it.taxRateId = own; return "item"; }
    return "document";
  });
}

/**
 * Fix 646: a General company's document may only use tax codes valid on its date and meant for its side (sales or purchases).
 * Other companies: nothing is checked.
 */
export async function assertTaxCodesUsable(sql: Sql, side: "sales" | "purchases", date: string, ids: Array<string | null | undefined>): Promise<void> {
  if (activeRegime() !== "GEN") return;
  const wanted = [...new Set(ids.map((x) => String(x || "").trim()).filter(Boolean))];
  if (!wanted.length) return;
  const rows = await sql.query<Record<string, unknown>>("select * from tax_rates where id = any($1::text[])", [wanted]);
  const all = (await sql.query<Record<string, unknown>>("select * from tax_rates where coalesce(is_active, true) = true").catch(() => [])).map((r) => mapRate(r) as TaxCodeRow);
  for (const r of rows) {
    const row = mapRate(r) as TaxCodeRow;
    const problem = taxCodeProblem(row, side, date);
    if (!problem) continue;
    // Fix 650: name the version of the same code that is valid on that date, when there is one
    const other = all.find((o) => o.id !== row.id && o.code.toLowerCase() === row.code.toLowerCase() && !taxCodeProblem(o, side, date));
    throw new Error(other ? `${problem} Use ${other.name} (the version of ${row.code} valid on that date).` : problem);
  }
}

async function usedOnDocuments(sql: Sql, rate: TaxRateRow): Promise<number> {
  // Fix 954: a rate used only on a line counts too
  let n = await rateDocuments(sql, rate.id);
  const kind = historicalVatKind(rate.id);
  if (!kind) return n;
  for (const table of ["invoices", "purchases"]) {
    const old = await sql.query<{ n: number }>(
      `select count(*)::int as n from ${table} where tax_rate_id is null and upper(coalesce(vat_kind, 'STANDARD')) = $1`,
      [kind],
    ).catch(() => [{ n: 0 }]);
    n += asNum(old[0]?.n);
  }
  return n;
}

export async function resolveVatPercent(sql: Sql, table: "invoices" | "proformas" | "quotations" | "purchases", editId: string) {
  await ensureTaxRates(sql);
  if (editId) {
    const rows = await sql.query<{ vat_rate_pct: number | null; tax_rate_id: string | null }>(
      `select vat_rate_pct, tax_rate_id from ${table} where id = $1`,
      [editId],
    ).catch(() => []);
    const stored = rows[0]?.vat_rate_pct;
    if (stored != null && stored !== undefined && String(stored) !== "") {
      return { percent: asNum(stored), taxRateId: rows[0]?.tax_rate_id ? asStr(rows[0].tax_rate_id) : null };
    }
    return { percent: 5, taxRateId: null as string | null };
  }
  const def = await sql.query<{ id: string; rate: number }>(
    "select id, rate from tax_rates where is_default = true and is_active = true order by created_at limit 1",
  ).catch(() => []);
  if (def[0]) return { percent: asNum(def[0].rate), taxRateId: asStr(def[0].id) };
  const settings = await getSettings(sql);
  return { percent: Number(settings.vat_rate) || standardTaxRatePct(), taxRateId: null as string | null };
}

export async function stampVatRate(sql: Sql, table: "invoices" | "proformas" | "quotations" | "purchases", id: string, percent: number, taxRateId: string | null) {
  await sql.query(`update ${table} set vat_rate_pct = $1, tax_rate_id = $2 where id = $3`, [percent, taxRateId, id]).catch(() => undefined);
}

const VAT_TABLES = ["invoices", "proformas", "quotations", "purchases"] as const;
type VatTable = (typeof VAT_TABLES)[number];

export async function resolveDocumentVat(
  sql: Sql,
  table: VatTable,
  editId: string,
  requestedId: string,
  requestedKind: string,
  /** Fix 114: the rate chosen for a reverse-charge document (it has no rate row of its own). Must be an active rate of the company. */
  reversePct?: number,
) {
  if (!VAT_TABLES.includes(table)) throw new Error("Tax rate is not available");
  await ensureTaxRates(sql);
  // Fix 639: a General company with no tax: every NEW document is saved with no tax, whatever the screen sent. An edit keeps the tax
  // the document was saved with (a document from before the tax was switched off stays as it was).
  if (noTaxCompany() && !editId) return { percent: 0, taxRateId: null as string | null, taxName: "", kind: "EXEMPT" as const };
  const kindReq = String(requestedKind || "").toUpperCase();
  // Fix 640: a General company uses reverse charge only when its tax setup allows it. An edit of a document already saved that way keeps it.
  if (kindReq === "REVERSE" && !editId && activeRegime() === "GEN" && !generalTax().reverseCharge) {
    throw new Error(GEN_NO_REVERSE);
  }
  // A reverse-charge document takes its rate from the company's rate list (reversePct), never from a tax rate id: sending both used
  // to store an ordinary taxed document (the tax payable to the supplier) under the reverse-charge label.
  if (kindReq === "REVERSE" && requestedId) throw new Error("A reverse-charge document has no tax rate of its own. Choose the reverse-charge rate, not a tax rate.");
  if (kindReq === "REVERSE" && !requestedId) {
    // Fix 114: the company's standard rate (UAE 5%, India 18%), not a fixed 5
    let percent = standardTaxRatePct();
    if (editId) {
      const rows = await sql.query<{ vat_rate_pct: number | null }>(
        `select vat_rate_pct from ${table} where id = $1`,
        [editId],
      ).catch(() => []);
      if (rows[0]?.vat_rate_pct != null && String(rows[0].vat_rate_pct) !== "") percent = asNum(rows[0].vat_rate_pct);
    }
    if (reversePct != null && Number.isFinite(Number(reversePct)) && Math.abs(Number(reversePct) - percent) > 0.0001) {
      const ok = await sql.query<{ id: string }>(
        "select id from tax_rates where coalesce(is_active, true) = true and abs(rate - $1) < 0.0001 and rate > 0 limit 1",
        [Number(reversePct)],
      );
      if (!ok[0]) throw new Error("This reverse-charge rate is not one of the active tax rates.");
      percent = Number(reversePct);
    }
    return { percent, taxRateId: null as string | null, taxName: "", kind: "REVERSE" as const };
  }
  let stored: { vat_rate_pct: number | null; tax_rate_id: string | null; vat_kind?: string | null } | undefined;
  const withKind = table === "invoices" || table === "purchases";
  if (editId) {
    const rows = await sql.query<{ vat_rate_pct: number | null; tax_rate_id: string | null; vat_kind?: string | null }>(
      withKind
        ? `select vat_rate_pct, tax_rate_id, vat_kind from ${table} where id = $1`
        : `select vat_rate_pct, tax_rate_id from ${table} where id = $1`,
      [editId],
    ).catch(() => []);
    stored = rows[0];
  }
  const implied = stored?.tax_rate_id ? asStr(stored.tax_rate_id) : stored ? legacyTaxRateId(asStr(stored.vat_kind)) : null;
  const frozen = stored && stored.vat_rate_pct != null && String(stored.vat_rate_pct) !== "" ? asNum(stored.vat_rate_pct) : stored ? standardTaxRatePct() : null;
  if (stored && frozen != null && (!requestedId || requestedId === implied)) {
    const nameRows = implied
      ? await sql.query<{ name: string }>("select name from tax_rates where id = $1", [implied]).catch(() => [])
      : [];
    return {
      percent: frozen,
      taxRateId: implied,
      taxName: nameRows[0] ? asStr(nameRows[0].name) : "",
      kind: asVatKindSafe(stored.vat_kind),
    };
  }
  if (requestedId) {
    const rows = await sql.query<{ id: string; name: string; rate: number; is_active: boolean | null }>(
      "select id, name, rate, is_active from tax_rates where id = $1",
      [requestedId],
    );
    if (!rows[0]) throw new Error("Tax rate is not available");
    if (rows[0].is_active === false) throw new Error("This tax rate is not active");
    const rate = asNum(rows[0].rate);
    const name = asStr(rows[0].name);
    return { percent: rate, taxRateId: asStr(rows[0].id), taxName: name, kind: (await generalKind(sql, asStr(rows[0].id))) ?? kindForRate(name, rate) };
  }
  const def = await sql.query<{ id: string; name: string; rate: number }>(
    "select id, name, rate from tax_rates where is_default = true and is_active = true order by created_at limit 1",
  ).catch(() => []);
  if (def[0]) {
    const rate = asNum(def[0].rate);
    const name = asStr(def[0].name);
    return { percent: rate, taxRateId: asStr(def[0].id), taxName: name, kind: (await generalKind(sql, asStr(def[0].id))) ?? kindForRate(name, rate) };
  }
  const settings = await getSettings(sql);
  const percent = Number(settings.vat_rate) || standardTaxRatePct();
  return { percent, taxRateId: null as string | null, taxName: "", kind: percent === 0 ? "ZERO" as const : "STANDARD" as const };
}

export const GEN_NO_REVERSE = "Reverse charge is not switched on for this company. Switch it on in Settings > Tax > Tax setup first.";

function asVatKindSafe(v: unknown): "STANDARD" | "ZERO" | "EXEMPT" | "REVERSE" {
  const s = String(v || "STANDARD").toUpperCase();
  if (s === "ZERO" || s === "EXEMPT" || s === "REVERSE") return s;
  return "STANDARD";
}

export { applyLineTaxes, readTaxEngineMode } from "@/lib/server/line-taxes";

const ITEM_TABLES = ["invoice_items", "proforma_items", "quotation_items", "purchase_items", "purchase_order_items"] as const;

export async function stampItemTax(
  sql: Sql,
  table: (typeof ITEM_TABLES)[number],
  lineId: string,
  item: { taxRateId?: string | null; taxName?: string | null; taxPercent?: number | null; taxNote?: string | null },
) {
  if (!ITEM_TABLES.includes(table)) return;
  await sql.query(
    `update ${table} set tax_rate_id = $1, tax_rate_name = $2, tax_rate_value = $3 where id = $4`,
    [item.taxRateId || null, item.taxName || null, item.taxPercent ?? null, lineId],
  ).catch(() => undefined);
  if (table !== "purchase_order_items") await stampTaxNote(sql, table, lineId, item.taxNote);
}

/**
 * Fix 650: why a General line's tax code was changed by hand. Only written when there is a reason (the column comes with migration
 * 0136 and books-repair); other companies: nothing is written.
 */
export async function stampTaxNote(sql: Sql, table: "invoice_items" | "purchase_items" | "proforma_items" | "quotation_items", lineId: string, note: string | null | undefined) {
  const text = String(note || "").trim().slice(0, 120);
  if (!text || activeRegime() !== "GEN") return;
  await sql.query(`update ${table} set tax_note = $1 where id = $2`, [text, lineId]);
}

/** Fix 650: reads the default tax code of an item, a customer or a vendor (General companies). */
export const getTaxDefault = createServerFn({ method: "GET", name: "tax-rates.getTaxDefault" })
  .middleware([authMiddleware])
  .validator((d: { kind?: string; id?: string }) => d || {})
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireActiveStaff } = await import("@/lib/staff");
    await requireActiveStaff(sql, context.userId);
    const table = data.kind === "item" ? "items" : data.kind === "customer" ? "customers" : data.kind === "supplier" ? "suppliers" : "";
    if (!table || !data.id) return { taxRateId: "" };
    const rows = await sql.query<{ d: string | null }>(`select to_jsonb(x) ->> 'default_tax_rate_id' as d from ${table} x where id = $1`, [String(data.id)]).catch(() => []);
    return { taxRateId: String(rows[0]?.d || "") };
  });

/** Fix 650: sets (or clears) the default tax code of an item, a customer or a vendor. Needs the edit right of that list. */
export const setTaxDefault = createServerFn({ method: "POST", name: "tax-rates.setTaxDefault" })
  .middleware([authMiddleware])
  .validator((d: { kind?: string; id?: string; taxRateId?: string }) => d || {})
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const kind = String(data.kind || "");
    const table = kind === "item" ? "items" : kind === "customer" ? "customers" : kind === "supplier" ? "suppliers" : "";
    if (!table) throw new Error("Unknown record.");
    const { requireModule, writeAudit } = await import("@/lib/staff");
    const staff = await requireModule(sql, context.userId, kind === "item" ? "inventory" : kind === "customer" ? "customers" : "vendors", "edit");
    if (activeRegime() !== "GEN") throw new Error("Default tax codes are for General companies.");
    const id = String(data.id || "");
    const rateId = String(data.taxRateId || "");
    const { withTx } = await import("@/lib/app-db");
    return withTx(sql, async () => {
      const found = await sql.query<{ id: string }>(`select id from ${table} where id = $1`, [id]);
      if (!found[0]) throw new Error("Record not found.");
      if (rateId) {
        const rate = await sql.query<Record<string, unknown>>("select * from tax_rates where id = $1", [rateId]);
        if (!rate[0] || rate[0].is_active === false) throw new Error("This tax code is not active.");
        const scope = taxCodeOf(rate[0]).scope;
        if (kind === "customer" && scope === "purchases") throw new Error("This tax code is for purchases only.");
        if (kind === "supplier" && scope === "sales") throw new Error("This tax code is for sales only.");
      }
      await sql.query(`update ${table} set default_tax_rate_id = $1 where id = $2`, [rateId || null, id]);
      await writeAudit(sql, staff, { action: "TAX_DEFAULT_SET", entityType: kind, entityId: id, notes: rateId ? `Default tax code set (${rateId}).` : "Default tax code removed." });
      return { ok: true, taxRateId: rateId };
    });
  });

/** Fix 650: the tax code a new line would take (party, item, else none = the document's) and where it comes from. */
export const lineTaxDefault = createServerFn({ method: "GET", name: "tax-rates.lineTaxDefault" })
  .middleware([authMiddleware])
  .validator((d: { side?: string; partyId?: string; itemId?: string }) => d || {})
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireActiveStaff } = await import("@/lib/staff");
    await requireActiveStaff(sql, context.userId);
    const line = { itemId: String(data.itemId || ""), taxRateId: "" };
    const [source] = await applyTaxDefaults(sql, data.side === "purchases" ? "purchases" : "sales", String(data.partyId || ""), [line]);
    return { taxRateId: line.taxRateId || "", source };
  });

export const listTaxRates = createServerFn({ method: "GET", name: "tax-rates.listTaxRates" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const { requireActiveStaff } = await import("@/lib/staff");
    await requireActiveStaff(sql, context.userId);
    await ensureTaxRates(sql);
    const rows = await sql.query<Record<string, unknown>>("select * from tax_rates order by is_default desc, name");
    return rows.map(mapRate);
  });

export const saveTaxRate = createServerFn({ method: "POST", name: "tax-rates.saveTaxRate" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireModule } = await import("@/lib/staff");
    await requireModule(sql, context.userId, "taxSettings", "edit");
    await ensureTaxRates(sql);
    const id = data.id ? String(data.id) : "";
    const existing = await sql.query<Record<string, unknown>>("select id, name from tax_rates");
    const checked = validateTaxRate(data, existing.map((row) => ({ id: asStr(row.id), name: asStr(row.name) })), id || undefined);
    if (!checked.ok) throw new Error(checked.reason);
    const makeDefault = data.isDefault === true;
    const active = data.isActive !== false;
    // Fix 646: a General company's rate is a tax code version; its fields are checked (no overlapping active versions of one code)
    let code: TaxCodeFields | null = null;
    if (activeRegime() === "GEN") {
      const all = (await sql.query<Record<string, unknown>>("select * from tax_rates")).map((r) => mapRate(r) as TaxCodeRow);
      const checkedCode = checkTaxCode(data, { id: id || undefined, name: checked.value.name, rate: checked.value.rate, isActive: active }, all);
      if (!checkedCode.ok) throw new Error(checkedCode.reason);
      code = checkedCode.value;
    }
    if (id && !active) {
      const full = await sql.query<Record<string, unknown>>("select * from tax_rates where id = $1", [id]);
      if (full[0] && mapRate(full[0]).isDefault) {
        const others = await sql.query<{ id: string }>("select id from tax_rates where id <> $1 and is_active = true order by name limit 1", [id]);
        if (others[0]) {
          await sql.query("update tax_rates set is_default = false, updated_at = now() where id = $1", [id]);
          await sql.query("update tax_rates set is_default = true, updated_at = now() where id = $1", [others[0].id]);
        }
      }
    }
    let savedId = id;
    if (id) {
      await sql.query(
        "update tax_rates set name = $1, rate = $2, type = $3, is_active = $4, updated_at = now() where id = $5",
        [checked.value.name, checked.value.rate, checked.value.type, active, id],
      );
    } else {
      savedId = nid();
      await sql.query(
        "insert into tax_rates (id, name, rate, type, is_default, is_active) values ($1,$2,$3,$4,false,$5)",
        [savedId, checked.value.name, checked.value.rate, checked.value.type, active],
      );
    }
    if (code) {
      await sql.query(
        "update tax_rates set code = $1, label = $2, category = $3, scope = $4, authority = $5, exempt_reason = $6, valid_from = $7, valid_to = $8 where id = $9",
        [code.code, code.label || null, code.category, code.scope, code.authority || null, code.exemptReason || null, code.validFrom || null, code.validTo || null, savedId],
      );
    }
    if (makeDefault) {
      await sql.query("update tax_rates set is_default = false, updated_at = now() where id <> $1", [savedId]);
      await sql.query("update tax_rates set is_default = true, is_active = true, updated_at = now() where id = $1", [savedId]);
      await sql.query("update settings set vat_rate = $1 where id = 'company'", [checked.value.rate]).catch(() => undefined);
    }
    return { id: savedId };
  });

export const deleteTaxRate = createServerFn({ method: "POST", name: "tax-rates.deleteTaxRate" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireModule } = await import("@/lib/staff");
    await requireModule(sql, context.userId, "taxSettings", "edit");
    await ensureTaxRates(sql);
    const rows = await sql.query<Record<string, unknown>>("select * from tax_rates where id = $1", [data.id]);
    if (!rows[0]) throw new Error("Tax rate not found");
    const rate = mapRate(rows[0]);
    const used = await usedOnDocuments(sql, rate);
    if (used > 0) {
      throw new Error(taxDeleteMessage(used));
    }
    await sql.query("delete from tax_rates where id = $1", [data.id]);
    if (rate.isDefault) {
      const next = await sql.query<{ id: string; rate: number }>("select id, rate from tax_rates where is_active = true order by name limit 1");
      if (next[0]) {
        await sql.query("update tax_rates set is_default = true, updated_at = now() where id = $1", [next[0].id]);
        await sql.query("update settings set vat_rate = $1 where id = 'company'", [asNum(next[0].rate)]).catch(() => undefined);
      }
    }
    return { ok: true };
  });
