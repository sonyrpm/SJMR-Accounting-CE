import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { cleanUnitCode } from "@/lib/item-catalog";
import { ensureItemCatalog, ensureItemUnitSchema } from "@/lib/item-catalog-seed";
import {
  baseQuantity,
  chooseFactor,
  factorFromRelation,
  packLabel,
  qtyOf,
  relationLabel,
  type FactorChoice,
} from "@/lib/item-units";
import { requireModule, writeAudit } from "@/lib/staff";

const LINE_TABLES = new Set([
  "invoice_items",
  "proforma_items",
  "quotation_items",
  "purchase_items",
  "purchase_order_items",
  "delivery_note_items",
]);

export type SavedUnitSnap = { id: string; unit: string; factor: number | null };
export type ResolvedLine =
  | { ok: true; unit: string; factor: number; baseQty: number }
  | { ok: false; error: string };

export async function syncBaseUnit(sql: Sql, itemId: string, unit: string) {
  await ensureItemUnitSchema(sql);
  const code = cleanUnitCode(unit);
  if (!itemId || !code) return;
  const rows = await sql.query<{ id: string; unit_code: string }>(
    "select id, unit_code from item_units where item_id = $1 and is_base = true and retired_at is null",
    [itemId],
  );
  if (!rows[0]) {
    await sql.query(
      `insert into item_units (id, company_id, item_id, unit_code, factor_to_base, is_base, active)
       values ($1,'company',$2,$3,1,true,true)`,
      [nid(), itemId, code],
    );
    return;
  }
  if (cleanUnitCode(rows[0].unit_code) !== code) {
    await sql.query("update item_units set unit_code = $1 where id = $2", [code, rows[0].id]);
  }
}

export async function writeLineUnit(
  sql: Sql,
  table: string,
  lineId: string,
  snap: { unit: string; factor: number; baseQty: number },
) {
  if (!LINE_TABLES.has(table) || !lineId) return;
  await sql.query(
    `update ${table} set unit_label = $1, unit_factor = $2, base_qty = $3 where id = $4`,
    [snap.unit || null, snap.factor, snap.baseQty, lineId],
  );
}

function placeholders(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => `$${start + index}`).join(", ");
}

export async function resolveDocumentLines(
  sql: Sql,
  items: Array<{ id?: string; itemId?: string | null; quantity: number; unitCode?: string | null }>,
  saved: SavedUnitSnap[] = [],
): Promise<ResolvedLine[]> {
  await ensureItemUnitSchema(sql);
  const ids = [...new Set(items.map((row) => String(row.itemId || "")).filter(Boolean))];
  const bases = new Map<string, string>();
  const active = new Map<string, Array<{ unit: string; factor: number; isBase: boolean }>>();
  if (ids.length) {
    const ph = placeholders(1, ids.length);
    const itemRows = await sql.query<{ id: string; unit: string }>(
      `select id, unit from items where id in (${ph})`,
      ids,
    );
    for (const row of itemRows) bases.set(asStr(row.id), asStr(row.unit));
    const mapRows = await sql.query<{ item_id: string; unit_code: string; factor_to_base: number; is_base: boolean }>(
      `select item_id, unit_code, factor_to_base, is_base
       from item_units
       where retired_at is null and active = true and item_id in (${ph})`,
      ids,
    );
    for (const row of mapRows) {
      const list = active.get(asStr(row.item_id)) || [];
      list.push({ unit: asStr(row.unit_code), factor: asNum(row.factor_to_base), isBase: row.is_base === true });
      active.set(asStr(row.item_id), list);
    }
  }
  return items.map((item) => {
    const itemId = String(item.itemId || "");
    if (!itemId) {
      return { ok: true as const, unit: cleanUnitCode(item.unitCode || ""), factor: 1, baseQty: qtyOf(item.quantity) };
    }
    const savedRow = item.id ? saved.find((row) => row.id === item.id) : undefined;
    const chosen: FactorChoice = chooseFactor({
      requestedUnit: item.unitCode || "",
      baseUnit: bases.get(itemId) || "",
      savedUnit: savedRow?.unit || "",
      savedFactor: savedRow ? savedRow.factor : undefined,
      hasSaved: Boolean(savedRow),
      active: active.get(itemId) || [],
    });
    if (!chosen.ok) return chosen;
    return { ok: true as const, unit: chosen.unit, factor: chosen.factor, baseQty: baseQuantity(item.quantity, chosen.factor) };
  });
}

export function assertResolved(lines: ResolvedLine[]) {
  const ready: Array<{ unit: string; factor: number; baseQty: number }> = [];
  for (const line of lines) {
    if (!line.ok) throw new Error(line.error);
    ready.push(line);
  }
  return ready;
}

export type ItemConversion = {
  itemId: string;
  code: string;
  name: string;
  baseUnit: string;
  secondaryUnit: string;
  factor: number | null;
  relation: string;
  defaultSalesUnit: string;
  defaultPurchaseUnit: string;
  salesPrice: number | null;
  purchasePrice: number | null;
  service: boolean;
  packLabel: string;
};

export async function attachItemUnits<T extends {
  id: string;
  unit?: string | null;
  stock_qty?: number;
  is_service?: boolean;
  item_kind?: string;
  default_sales_unit?: string | null;
  default_purchase_unit?: string | null;
}>(sql: Sql, items: T[]) {
  if (!items.length) return items;
  const maps = await sql.query<Record<string, unknown>>(
    `select item_id, unit_code, factor_to_base, sales_price, purchase_price
     from item_units
     where retired_at is null and active = true and is_base = false and item_id = any($1::text[])`,
    [items.map((item) => item.id)],
  );
  const byItem = new Map<string, Record<string, unknown>>();
  for (const row of maps) byItem.set(asStr(row.item_id), row);
  return items.map((item) => {
    const alt = byItem.get(item.id);
    if (!alt) return item;
    const factor = asNum(alt.factor_to_base);
    const secondary = cleanUnitCode(asStr(alt.unit_code));
    const base = String(item.unit || "");
    const service = item.is_service === true || item.item_kind === "SERVICE" || item.item_kind === "EXPENSE";
    const good = factor > 0 ? factor : null;
    return {
      ...item,
      secondary_unit: secondary || null,
      secondary_factor: good,
      secondary_sales_price: alt.sales_price != null && alt.sales_price !== "" ? asNum(alt.sales_price) : null,
      secondary_purchase_price: alt.purchase_price != null && alt.purchase_price !== "" ? asNum(alt.purchase_price) : null,
      default_sales_unit: item.default_sales_unit || base,
      default_purchase_unit: item.default_purchase_unit || base,
      pack_label: !service && secondary && good && good > 1 ? packLabel(asNum(item.stock_qty), base, secondary, good) || null : null,
    };
  });
}

export async function loadItemConversions(sql: Sql): Promise<ItemConversion[]> {
  await ensureItemCatalog(sql);
  const items = await sql.query<Record<string, unknown>>(
    `select id, code, name, unit, stock_qty, is_service, item_kind, default_sales_unit, default_purchase_unit
     from items order by name`,
  );
  const maps = await sql.query<Record<string, unknown>>(
    `select item_id, unit_code, factor_to_base, sales_price, purchase_price
     from item_units
     where retired_at is null and active = true and is_base = false`,
  );
  const byItem = new Map<string, Record<string, unknown>>();
  for (const row of maps) byItem.set(asStr(row.item_id), row);
  return items.map((item) => {
    const alt = byItem.get(asStr(item.id));
    const factor = alt ? asNum(alt.factor_to_base) : null;
    const secondary = alt ? cleanUnitCode(asStr(alt.unit_code)) : "";
    const base = asStr(item.unit);
    const service = item.is_service === true || asStr(item.item_kind) === "SERVICE" || asStr(item.item_kind) === "EXPENSE";
    return {
      itemId: asStr(item.id),
      code: item.code ? asStr(item.code) : "",
      name: asStr(item.name),
      baseUnit: base,
      secondaryUnit: secondary,
      factor: factor && factor > 0 ? factor : null,
      relation: secondary && factor && factor > 0 ? relationLabel(base, secondary, factor) : "",
      defaultSalesUnit: item.default_sales_unit ? asStr(item.default_sales_unit) : base,
      defaultPurchaseUnit: item.default_purchase_unit ? asStr(item.default_purchase_unit) : base,
      salesPrice: alt && alt.sales_price != null && alt.sales_price !== "" ? asNum(alt.sales_price) : null,
      purchasePrice: alt && alt.purchase_price != null && alt.purchase_price !== "" ? asNum(alt.purchase_price) : null,
      service,
      packLabel: !service && secondary && factor && factor > 1 ? packLabel(asNum(item.stock_qty), base, secondary, factor) || "" : "",
    };
  });
}

async function requireConversionRead(sql: Sql, userId: string) {
  const modules = ["inventory", "invoices", "purchases", "quotations", "proformas", "pos", "settings"] as const;
  let last: unknown = null;
  for (const moduleName of modules) {
    try {
      return await requireModule(sql, userId, moduleName, "view");
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error("You do not have permission for this action");
}

export const listItemConversions = createServerFn({ method: "GET", name: "item-units.listItemConversions" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireConversionRead(sql, context.userId);
    return loadItemConversions(sql);
  });

export const saveItemConversion = createServerFn({ method: "POST", name: "item-units.saveItemConversion" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    let staff;
    try {
      staff = await requireModule(sql, context.userId, "inventory", "edit");
    } catch {
      staff = await requireModule(sql, context.userId, "inventory", "add");
    }
    await ensureItemCatalog(sql);
    const itemId = String(data.itemId || "");
    const item = await sql.query<{ id: string; unit: string; is_service: boolean; item_kind: string | null; code: string | null }>(
      "select id, unit, is_service, item_kind, code from items where id = $1",
      [itemId],
    );
    if (!item[0]) throw new Error("Item not found");
    const base = cleanUnitCode(item[0].unit);
    if (!base) throw new Error("Unit is required");
    await syncBaseUnit(sql, itemId, base);
    const secondaryRaw = String(data.secondaryUnit || "").trim();
    const service = item[0].is_service === true || asStr(item[0].item_kind) === "SERVICE" || asStr(item[0].item_kind) === "EXPENSE";
    if (!secondaryRaw || /^none$/i.test(secondaryRaw)) {
      if (service) {
        await sql.query(
          "update item_units set active = false, retired_at = now() where item_id = $1 and is_base = false and retired_at is null",
          [itemId],
        );
        await sql.query("update items set default_sales_unit = null, default_purchase_unit = null where id = $1", [itemId]);
        return { itemId, secondaryUnit: "", relation: "" };
      }
      await sql.query(
        "update item_units set active = false, retired_at = now() where item_id = $1 and is_base = false and retired_at is null",
        [itemId],
      );
      await sql.query("update items set default_sales_unit = null, default_purchase_unit = null where id = $1", [itemId]);
      await writeAudit(sql, staff, {
        action: "ITEM_UNIT",
        entityType: "Item",
        entityId: itemId,
        entityNo: item[0].code || base,
        notes: "Secondary unit cleared",
      });
      return { itemId, secondaryUnit: "", relation: "" };
    }
    if (service) throw new Error("A service does not use a stock unit conversion");
    const secondary = cleanUnitCode(secondaryRaw);
    if (!secondary || secondary === base) throw new Error("Choose a secondary unit that is different from the stock unit");
    const known = await sql.query<{ code: string }>(
      "select code from inventory_units where upper(code) = upper($1)",
      [secondary],
    );
    if (!known[0]) throw new Error("That unit is not in the unit list");
    let factor = 0;
    const leftUnit = String(data.leftUnit || "");
    const rightUnit = String(data.rightUnit || "");
    if (leftUnit && rightUnit) {
      const related = factorFromRelation(base, secondary, asNum(data.leftQty), leftUnit, asNum(data.rightQty), rightUnit);
      if (!related.ok) throw new Error(related.error);
      factor = related.factor;
    } else if (asNum(data.factorToBase) > 0) {
      factor = qtyOf(asNum(data.factorToBase));
    }
    if (!(factor > 0)) throw new Error("Conversion quantity must be greater than zero");
    const salesDefault = cleanUnitCode(String(data.defaultSalesUnit || ""));
    const purchaseDefault = cleanUnitCode(String(data.defaultPurchaseUnit || ""));
    if (salesDefault && salesDefault !== base && salesDefault !== secondary) throw new Error("Default sales unit must be the stock unit or the secondary unit");
    if (purchaseDefault && purchaseDefault !== base && purchaseDefault !== secondary) throw new Error("Default purchase unit must be the stock unit or the secondary unit");
    const salesPrice = data.salesPrice == null || data.salesPrice === "" ? null : asNum(data.salesPrice);
    const purchasePrice = data.purchasePrice == null || data.purchasePrice === "" ? null : asNum(data.purchasePrice);
    if (salesPrice != null && salesPrice < 0) throw new Error("Price cannot be negative");
    if (purchasePrice != null && purchasePrice < 0) throw new Error("Price cannot be negative");
    const current = await sql.query<{ id: string; unit_code: string; factor_to_base: number }>(
      "select id, unit_code, factor_to_base from item_units where item_id = $1 and is_base = false and retired_at is null",
      [itemId],
    );
    for (const row of current) {
      if (cleanUnitCode(row.unit_code) === secondary && Math.abs(asNum(row.factor_to_base) - factor) < 0.0000001) {
        await sql.query(
          "update item_units set sales_price = $1, purchase_price = $2, active = true where id = $3",
          [salesPrice, purchasePrice, row.id],
        );
      } else {
        await sql.query("update item_units set active = false, retired_at = now() where id = $1", [row.id]);
      }
    }
    const still = await sql.query<{ id: string }>(
      "select id from item_units where item_id = $1 and upper(unit_code) = upper($2) and is_base = false and retired_at is null",
      [itemId, secondary],
    );
    if (!still[0]) {
      await sql.query(
        `insert into item_units (id, company_id, item_id, unit_code, factor_to_base, is_base, active, sales_price, purchase_price)
         values ($1,'company',$2,$3,$4,false,true,$5,$6)`,
        [nid(), itemId, secondary, factor, salesPrice, purchasePrice],
      );
    }
    await sql.query(
      "update items set default_sales_unit = $1, default_purchase_unit = $2 where id = $3",
      [salesDefault && salesDefault !== base ? salesDefault : null, purchaseDefault && purchaseDefault !== base ? purchaseDefault : null, itemId],
    );
    const relation = relationLabel(base, secondary, factor);
    await writeAudit(sql, staff, {
      action: "ITEM_UNIT",
      entityType: "Item",
      entityId: itemId,
      entityNo: item[0].code || base,
      notes: relation,
    });
    return { itemId, secondaryUnit: secondary, factor, relation };
  });
