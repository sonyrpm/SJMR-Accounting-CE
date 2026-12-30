import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { requireActiveStaff, requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { getSettings } from "@/lib/server/helpers";
import { cleanListPrice, cleanPct, LIST_NAME_MAX, type CustomerPrices, type PriceList } from "@/lib/price-lists";

/** Fix 936: price lists. A list belongs to customers; it only proposes the price on a new sales line. Saved documents never change. */
type Row = Record<string, unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const PAGE = 100;
async function needOn(sql: Sql) {
  if (!(await getSettings(sql)).price_lists_on) throw new Error("Price lists are switched off in Settings > Sales & purchases.");
}
const mapList = (r: Row): PriceList => ({ id: asStr(r.id), name: asStr(r.name), pct: asNum(r.pct), isActive: r.is_active !== false });

export type PriceListRow = PriceList & { customers: number; own: number };
export const listPriceLists = createServerFn({ method: "GET", name: "price-lists.listPriceLists" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<PriceListRow[]> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    // the customer form needs the names too
    if (!hasPerm(staff.permissions, "inventory", "view", staff.role) && !hasPerm(staff.permissions, "customers", "view", staff.role)) throw new Error("You do not have permission for this action");
    if (!(await getSettings(sql)).price_lists_on) return [];
    const rows = await sql.query<Row>(
      `select l.*, (select count(*)::int from customers c where c.price_list_id = l.id) as customers, (select count(*)::int from price_list_items i where i.list_id = l.id) as own
         from price_lists l order by lower(l.name)`,
    );
    return rows.map((r) => ({ ...mapList(r), customers: asNum(r.customers), own: asNum(r.own) }));
  });

export const savePriceList = createServerFn({ method: "POST", name: "price-lists.savePriceList" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; name: string; pct?: unknown; isActive?: boolean; copyFrom?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(), id = text(data.id, 100);
    const staff = await requireModule(sql, context.userId, "inventory", id ? "edit" : "add");
    await needOn(sql);
    const name = text(data.name, LIST_NAME_MAX), pct = cleanPct(data.pct);
    if (!name) throw new Error("Enter a name for the price list.");
    return withTx(sql, async () => {
      if ((await sql.query("select id from price_lists where lower(name) = lower($1) and id <> $2", [name, id]))[0]) throw new Error(`There is already a price list named ${name}.`);
      const key = id || nid();
      if (id) {
        const done = await sql.query("update price_lists set name = $2, pct = $3, is_active = $4 where id = $1 returning id", [id, name, pct, data.isActive !== false]);
        if (!done[0]) throw new Error("This price list was not found. Reload the page.");
      } else {
        await sql.query("insert into price_lists (id, name, pct) values ($1, $2, $3)", [key, name, pct]);
        const from = text(data.copyFrom, 100);
        if (from) for (const r of await sql.query<Row>("select item_id, price from price_list_items where list_id = $1", [from])) await sql.query("insert into price_list_items (id, list_id, item_id, price) values ($1, $2, $3, $4)", [nid(), key, r.item_id, r.price]);
      }
      await writeAudit(sql, staff, { action: id ? "PRICE_LIST_CHANGED" : "PRICE_LIST_ADDED", entityType: "PriceList", entityId: key, entityNo: name, notes: `${pct}% on the normal price${data.isActive === false ? ", switched off" : ""}` });
      return { id: key };
    });
  });

export const deletePriceList = createServerFn({ method: "POST", name: "price-lists.deletePriceList" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => ({ id: text(d?.id, 100) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "inventory", "delete");
    await needOn(sql);
    return withTx(sql, async () => {
      const [list] = await sql.query<Row>("select * from price_lists where id = $1 for update", [data.id]);
      if (!list) throw new Error("This price list was not found. Reload the page.");
      const [n] = await sql.query<Row>("select count(*)::int as n from customers where price_list_id = $1", [data.id]);
      if (asNum(n?.n)) throw new Error(`${asNum(n.n)} ${asNum(n.n) === 1 ? "customer uses" : "customers use"} this price list. Give them another list first, or switch the list off.`);
      await sql.query("delete from price_list_items where list_id = $1", [data.id]);
      await sql.query("delete from price_lists where id = $1", [data.id]);
      await writeAudit(sql, staff, { action: "PRICE_LIST_DELETED", entityType: "PriceList", entityId: data.id, entityNo: asStr(list.name) });
      return { ok: true };
    });
  });

export type PriceListItem = { id: string; code: string; name: string; unit: string; normal: number; price: number | null };
export const priceListItems = createServerFn({ method: "GET", name: "price-lists.priceListItems" })
  .middleware([authMiddleware])
  .validator((d: { id: string; q?: string; own?: boolean; page?: number }) => ({ id: text(d?.id, 100), q: text(d?.q, 80), own: d?.own === true, page: Math.max(1, Math.min(10000, Math.floor(Number(d?.page) || 1))) }))
  .handler(async ({ data, context }): Promise<{ rows: PriceListItem[]; total: number; page: number; pages: number }> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventory", "view");
    await needOn(sql);
    const args: unknown[] = [data.id], where = ["i.is_active = true", "coalesce(i.item_type, 'SALE') in ('SALE', 'BOTH')"];
    if (data.own) where.push("p.price is not null");
    for (const word of data.q.split(/\s+/).filter(Boolean)) { args.push(`%${word.replace(/[\\%_]/g, "\\$&")}%`); where.push(`(coalesce(i.code, '') || ' ' || i.name) ilike $${args.length}`); }
    const from = `from items i left join price_list_items p on p.item_id = i.id and p.list_id = $1 where ${where.join(" and ")}`;
    const [n] = await sql.query<Row>(`select count(*)::int as n ${from}`, args), total = asNum(n?.n), pages = Math.max(1, Math.ceil(total / PAGE)), page = Math.min(data.page, pages);
    const rows = await sql.query<Row>(`select i.id, i.code, i.name, i.unit, i.unit_price, p.price ${from} order by lower(i.name), i.id limit ${PAGE} offset ${(page - 1) * PAGE}`, args);
    return { rows: rows.map((r) => ({ id: asStr(r.id), code: asStr(r.code), name: asStr(r.name), unit: asStr(r.unit), normal: asNum(r.unit_price), price: r.price == null ? null : asNum(r.price) })), total, page, pages };
  });

/** One price box. Empty = the item follows the list's percentage again. */
export const setListPrice = createServerFn({ method: "POST", name: "price-lists.setListPrice" })
  .middleware([authMiddleware])
  .validator((d: { listId: string; itemId: string; price: unknown }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "inventory", "edit");
    await needOn(sql);
    const listId = text(data.listId, 100), itemId = text(data.itemId, 100), price = cleanListPrice(data.price);
    return withTx(sql, async () => {
      const [list] = await sql.query<Row>("select name from price_lists where id = $1", [listId]), [item] = await sql.query<Row>("select name from items where id = $1", [itemId]);
      if (!list || !item) throw new Error("This price list or item was not found. Reload the page.");
      const [old] = await sql.query<Row>("select price from price_list_items where list_id = $1 and item_id = $2", [listId, itemId]);
      if (price === null) await sql.query("delete from price_list_items where list_id = $1 and item_id = $2", [listId, itemId]);
      else await sql.query("insert into price_list_items (id, list_id, item_id, price) values ($1, $2, $3, $4) on conflict (list_id, item_id) do update set price = excluded.price, updated_at = now()", [nid(), listId, itemId, price]);
      await writeAudit(sql, staff, { action: "LIST_PRICE", entityType: "PriceList", entityId: listId, entityNo: asStr(list.name), notes: `${asStr(item.name)}: ${old ? asNum(old.price) : "normal"} to ${price === null ? "normal" : price}` });
      return { price };
    });
  });

/** The prices of the customer's list for some items (the sales form). Null = no list, or the feature is off. */
export const customerPrices = createServerFn({ method: "GET", name: "price-lists.customerPrices" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; itemIds: string[] }) => ({ customerId: text(d?.customerId, 100), itemIds: (Array.isArray(d?.itemIds) ? d.itemIds : []).map((x) => text(x, 100)).filter(Boolean).slice(0, 500) }))
  .handler(async ({ data, context }): Promise<CustomerPrices | null> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    if (!(["invoices", "quotations", "proformas"] as const).some((m) => hasPerm(staff.permissions, m, "view", staff.role))) throw new Error("You do not have permission for this action");
    if (!data.customerId || !(await getSettings(sql)).price_lists_on) return null;
    const [list] = await sql.query<Row>("select l.* from customers c join price_lists l on l.id = c.price_list_id and l.is_active = true where c.id = $1", [data.customerId]);
    if (!list) return null;
    const rows = data.itemIds.length ? await sql.query<Row>("select item_id, price from price_list_items where list_id = $1 and item_id = any($2::text[])", [asStr(list.id), data.itemIds]) : [];
    return { id: asStr(list.id), name: asStr(list.name), pct: asNum(list.pct), prices: Object.fromEntries(rows.map((r) => [asStr(r.item_id), asNum(r.price)])) };
  });
