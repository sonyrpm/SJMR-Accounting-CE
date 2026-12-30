import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import type { Sql } from "@/lib/db";
import { placeDeleteMessage, validatePlace } from "@/lib/places";
import { ensurePlaces } from "@/lib/places-schema";

export type PlaceRow = {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
  isDefault: boolean;
  sortOrder: number;
};

const DOC_TABLES = ["invoices", "proformas", "quotations", "delivery_notes", "credit_notes", "debit_notes"] as const;

function mapPlace(row: Record<string, unknown>): PlaceRow {
  return {
    id: asStr(row.id),
    name: asStr(row.name),
    code: asStr(row.code),
    isActive: row.is_active == null ? true : asBool(row.is_active),
    isDefault: asBool(row.is_default),
    sortOrder: Number(row.sort_order || 0),
  };
}

async function usedOnDocuments(sql: Sql, id: string) {
  let n = 0;
  for (const table of DOC_TABLES) {
    const rows = await sql.query<{ n: number }>(
      `select count(*)::int as n from ${table} where place_of_supply_id = $1`,
      [id],
    ).catch(() => [{ n: 0 }]);
    n += Number(rows[0]?.n || 0);
  }
  return n;
}

export async function stampPlace(sql: Sql, table: (typeof DOC_TABLES)[number], id: string, requestedId: string) {
  if (!DOC_TABLES.includes(table)) return;
  await ensurePlaces(sql);
  if (!requestedId) {
    await sql.query(`update ${table} set place_of_supply_id = null, place_of_supply_name = null where id = $1`, [id]).catch(() => undefined);
    return;
  }
  const rows = await sql.query<Record<string, unknown>>("select id, name, is_active from places_of_supply where id = $1", [requestedId]);
  if (!rows[0] || (rows[0].is_active != null && !asBool(rows[0].is_active))) throw new Error("Place of Supply is not available");
  await sql.query(
    `update ${table} set place_of_supply_id = $1, place_of_supply_name = $2 where id = $3`,
    [asStr(rows[0].id), asStr(rows[0].name), id],
  ).catch(() => undefined);
}

export async function copyPlace(sql: Sql, fromTable: (typeof DOC_TABLES)[number], fromId: string, toTable: (typeof DOC_TABLES)[number], toId: string) {
  if (!fromId || !DOC_TABLES.includes(fromTable) || !DOC_TABLES.includes(toTable)) return;
  await ensurePlaces(sql);
  const rows = await sql.query<Record<string, unknown>>(
    `select place_of_supply_id, place_of_supply_name from ${fromTable} where id = $1`,
    [fromId],
  ).catch(() => []);
  if (!rows[0]?.place_of_supply_id) return;
  await sql.query(
    `update ${toTable} set place_of_supply_id = $1, place_of_supply_name = $2 where id = $3`,
    [asStr(rows[0].place_of_supply_id), rows[0].place_of_supply_name ? asStr(rows[0].place_of_supply_name) : null, toId],
  ).catch(() => undefined);
}

export const listPlaces = createServerFn({ method: "GET", name: "places.listPlaces" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const { requireActiveStaff } = await import("@/lib/staff");
    await requireActiveStaff(sql, context.userId);
    await ensurePlaces(sql);
    const rows = await sql.query<Record<string, unknown>>("select * from places_of_supply order by sort_order, name");
    return rows.map(mapPlace);
  });

export const savePlace = createServerFn({ method: "POST", name: "places.savePlace" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireModule } = await import("@/lib/staff");
    await requireModule(sql, context.userId, "taxSettings", "edit");
    await ensurePlaces(sql);
    const id = data.id ? String(data.id) : "";
    const existing = await sql.query<Record<string, unknown>>("select id, name, code from places_of_supply");
    const checked = validatePlace(
      data,
      existing.map((row) => ({ id: asStr(row.id), name: asStr(row.name), code: row.code ? asStr(row.code) : "" })),
      id || undefined,
    );
    if (!checked.ok) throw new Error(checked.reason);
    const active = data.isActive !== false;
    if (id) {
      await sql.query(
        "update places_of_supply set name = $1, code = $2, is_active = $3, is_default = case when $3 = false then false else is_default end, updated_at = now() where id = $4",
        [checked.value.name, checked.value.code || null, active, id],
      );
      return { id };
    }
    const savedId = nid();
    const sort = existing.length + 1;
    await sql.query(
      "insert into places_of_supply (id, name, code, is_active, sort_order) values ($1,$2,$3,$4,$5)",
      [savedId, checked.value.name, checked.value.code || null, active, sort],
    );
    return { id: savedId };
  });

export const deletePlace = createServerFn({ method: "POST", name: "places.deletePlace" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireModule } = await import("@/lib/staff");
    await requireModule(sql, context.userId, "taxSettings", "edit");
    await ensurePlaces(sql);
    const used = await usedOnDocuments(sql, data.id);
    if (used > 0) throw new Error(placeDeleteMessage(used));
    await sql.query("delete from places_of_supply where id = $1", [data.id]);
    return { ok: true };
  });

export const setDefaultPlace = createServerFn({ method: "POST", name: "places.setDefaultPlace" })
  .middleware([authMiddleware])
  .validator((d: { id?: string }) => ({ id: String(d?.id || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const { requireModule, writeAudit } = await import("@/lib/staff");
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    await ensurePlaces(sql);
    if (!data.id) {
      await sql.query("update places_of_supply set is_default = false, updated_at = now() where is_default = true");
      await writeAudit(sql, staff, { action: "CLEAR_DEFAULT_PLACE", entityType: "PlaceOfSupply", entityId: "places", notes: "Default place cleared" });
      return { ok: true };
    }
    const rows = await sql.query<Record<string, unknown>>("select id, name, is_active from places_of_supply where id = $1", [data.id]);
    if (!rows[0]) throw new Error("Place of Supply was not found");
    if (rows[0].is_active != null && !asBool(rows[0].is_active)) throw new Error("An inactive place cannot be the default");
    await sql.query("update places_of_supply set is_default = false, updated_at = now() where is_default = true and id <> $1", [data.id]);
    await sql.query("update places_of_supply set is_default = true, updated_at = now() where id = $1", [data.id]);
    await writeAudit(sql, staff, {
      action: "SET_DEFAULT_PLACE",
      entityType: "PlaceOfSupply",
      entityId: data.id,
      notes: asStr(rows[0].name),
    });
    return { ok: true };
  });
