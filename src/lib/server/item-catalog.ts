import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit } from "@/lib/staff";
import { cleanPrefix, cleanUnitCode, formatItemCode, chooseItemSequence } from "@/lib/item-catalog";
import { allocateItemCode, ensureItemCatalog, stampDocUnit } from "@/lib/item-catalog-seed";

export { allocateItemCode, ensureItemCatalog, stampDocUnit };

async function requireCatalogRead(sql: Sql, userId: string) {
  try {
    return await requireModule(sql, userId, "inventory", "view");
  } catch {
    return requireModule(sql, userId, "settings", "view");
  }
}

function mapCategory(row: Record<string, unknown>) {
  return {
    id: asStr(row.id),
    name: asStr(row.name),
    prefix: asStr(row.prefix),
    nextNo: asNum(row.next_no) || 1,
    isActive: row.is_active !== false,
    itemCount: asNum(row.item_count),
  };
}

function mapUnit(row: Record<string, unknown>) {
  return {
    id: asStr(row.id),
    name: asStr(row.name),
    code: asStr(row.code),
    isActive: row.is_active !== false,
    itemCount: asNum(row.item_count),
  };
}

export const listItemCategories = createServerFn({ method: "GET", name: "item-catalog.listItemCategories" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireCatalogRead(sql, context.userId);
    await ensureItemCatalog(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select c.*, (select count(*)::int from items i where i.category_id = c.id) as item_count
       from inventory_categories c order by c.name`,
    );
    return rows.map(mapCategory);
  });

export const saveItemCategory = createServerFn({ method: "POST", name: "item-catalog.saveItemCategory" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; name?: string; prefix?: string; isActive?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const id = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "settings", id ? "edit" : "edit");
    await ensureItemCatalog(sql);
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Category name is required");
    const active = data.isActive !== false;
    if (id) {
      const dup = await sql.query<{ id: string }>(
        "select id from inventory_categories where upper(name) = upper($1) and id <> $2",
        [name, id],
      );
      if (dup[0]) throw new Error("A category with that name already exists");
      await sql.query("update inventory_categories set name = $1, is_active = $2 where id = $3", [name, active, id]);
      await writeAudit(sql, staff, { action: "ITEM_CATEGORY", entityType: "Category", entityId: id, notes: name });
      return { id };
    }
    const prefix = cleanPrefix(String(data.prefix || ""));
    if (prefix.length < 2 || prefix.length > 4) throw new Error("Prefix must be 2 to 4 letters");
    const dupName = await sql.query("select id from inventory_categories where upper(name) = upper($1)", [name]);
    if (dupName[0]) throw new Error("A category with that name already exists");
    const dupPrefix = await sql.query("select id from inventory_categories where upper(prefix) = upper($1)", [prefix]);
    if (dupPrefix[0]) throw new Error("That prefix is already used");
    const newId = nid();
    await sql.query(
      "insert into inventory_categories (id, name, prefix, next_no, is_active) values ($1,$2,$3,1,$4)",
      [newId, name, prefix, active],
    );
    await writeAudit(sql, staff, { action: "ITEM_CATEGORY", entityType: "Category", entityId: newId, notes: `${name} ${prefix}` });
    return { id: newId };
  });

export const deleteItemCategory = createServerFn({ method: "POST", name: "item-catalog.deleteItemCategory" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "edit");
    const n = await sql.query<{ n: number }>("select count(*)::int as n from items where category_id = $1", [data.id]);
    const count = asNum(n[0]?.n);
    if (count > 0) throw new Error(`Cannot delete. ${count} items are using this category.`);
    await sql.query("delete from inventory_categories where id = $1", [data.id]);
    return { ok: true };
  });

export const listItemUnits = createServerFn({ method: "GET", name: "item-catalog.listItemUnits" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireCatalogRead(sql, context.userId);
    await ensureItemCatalog(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select u.*, (select count(*)::int from items i where upper(coalesce(i.unit,'')) = upper(u.code)) as item_count
       from inventory_units u order by u.name`,
    );
    return rows.map(mapUnit);
  });

export const saveItemUnit = createServerFn({ method: "POST", name: "item-catalog.saveItemUnit" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; name?: string; code?: string; isActive?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const id = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "settings", "edit");
    await ensureItemCatalog(sql);
    const name = String(data.name || "").trim();
    const code = cleanUnitCode(String(data.code || ""));
    if (!name) throw new Error("Unit name is required");
    if (code.length < 2 || code.length > 5) throw new Error("Short code must be 2 to 5 letters");
    const active = data.isActive !== false;
    if (id) {
      const old = await sql.query<{ code: string }>("select code from inventory_units where id = $1", [id]);
      if (!old[0]) throw new Error("Unit not found");
      const dup = await sql.query("select id from inventory_units where upper(code) = upper($1) and id <> $2", [code, id]);
      if (dup[0]) throw new Error("That short code is already used");
      await sql.query("update inventory_units set name = $1, code = $2, is_active = $3 where id = $4", [name, code, active, id]);
      if (asStr(old[0].code).toUpperCase() !== code) {
        await writeAudit(sql, staff, {
          action: "ITEM_UNIT_CODE",
          entityType: "Unit",
          entityId: id,
          notes: "New documents use the new short code. Saved documents keep the code they were printed with.",
          oldData: { code: old[0].code },
          newData: { code },
        });
      }
      return { id };
    }
    const dup = await sql.query("select id from inventory_units where upper(code) = upper($1)", [code]);
    if (dup[0]) throw new Error("That short code is already used");
    const newId = nid();
    await sql.query("insert into inventory_units (id, name, code, is_active) values ($1,$2,$3,$4)", [newId, name, code, active]);
    return { id: newId };
  });

export const deleteItemUnit = createServerFn({ method: "POST", name: "item-catalog.deleteItemUnit" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "edit");
    const unit = await sql.query<{ code: string }>("select code from inventory_units where id = $1", [data.id]);
    if (!unit[0]) throw new Error("Unit not found");
    const n = await sql.query<{ n: number }>(
      "select count(*)::int as n from items where upper(coalesce(unit,'')) = upper($1)",
      [unit[0].code],
    );
    const count = asNum(n[0]?.n);
    if (count > 0) {
      throw new Error(`Cannot delete unit. It is currently assigned to ${count} items. Please reassign those items to a different unit before deleting.`);
    }
    await sql.query("delete from inventory_units where id = $1", [data.id]);
    return { ok: true };
  });

export const previewItemCode = createServerFn({ method: "GET", name: "item-catalog.previewItemCode" })
  .middleware([authMiddleware])
  .validator((d: { categoryId?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireCatalogRead(sql, context.userId);
    await ensureItemCatalog(sql);
    const categoryId = String(data.categoryId || "");
    if (!categoryId) return { code: "" };
    const cats = await sql.query<{ prefix: string; next_no: number }>(
      "select prefix, next_no from inventory_categories where id = $1",
      [categoryId],
    );
    if (!cats[0]) return { code: "" };
    const prefix = cleanPrefix(cats[0].prefix);
    const existing = await sql.query<{ code: string }>("select code from items where code ilike $1", [`${prefix}-%`]);
    const n = chooseItemSequence(prefix, existing.map((r) => asStr(r.code)), asNum(cats[0].next_no) || 1);
    return { code: formatItemCode(prefix, n) };
  });
