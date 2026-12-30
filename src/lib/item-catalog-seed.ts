import type { Sql } from "@/lib/db";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_UNITS,
  cleanPrefix,
  formatItemCode,
  nextSequence,
  chooseItemSequence,
} from "@/lib/item-catalog";
import { keepGoingOnlyIfExists, onceSchema } from "@/lib/schema-ready";
import { ensureDocParentIndexes } from "@/lib/doc-parent-indexes";

const DOC_UNIT_TABLES = ["invoice_items", "proforma_items", "quotation_items", "purchase_items", "purchase_order_items"] as const;
const LINE_UNIT_TABLES = [...DOC_UNIT_TABLES, "delivery_note_items"] as const;

function num(v: unknown) {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown) {
  return v == null ? "" : String(v);
}

export async function stampDocUnit(sql: Sql, table: string, lineId: string, itemId?: string | null) {
  if (!DOC_UNIT_TABLES.includes(table as (typeof DOC_UNIT_TABLES)[number]) || !lineId || !itemId) return;
  try {
    const rows = await sql.query<{ unit: string }>("select unit from items where id = $1", [itemId]);
    const unit = rows[0]?.unit ? String(rows[0].unit) : "";
    if (!unit) return;
    await sql.query(`update ${table} set unit_label = $1 where id = $2 and coalesce(unit_label, '') = ''`, [unit, lineId]);
  } catch {
    /* column not created yet */
  }
}

export async function allocateItemCode(sql: Sql, categoryId: string): Promise<string> {
  try {
    await sql.query("select id from inventory_categories where id = $1 for update", [categoryId]);
  } catch {
    /* lock when the books engine supports it */
  }
  const cats = await sql.query<{ prefix: string; next_no: number; is_active: boolean }>(
    "select prefix, next_no, is_active from inventory_categories where id = $1",
    [categoryId],
  );
  if (!cats[0]) throw new Error("Category not found");
  if (cats[0].is_active === false) throw new Error("That category is inactive");
  const prefix = cleanPrefix(cats[0].prefix);
  if (prefix.length < 2) throw new Error("Category prefix is not valid");
  const existing = await sql.query<{ code: string }>("select code from items where code ilike $1", [`${prefix}-%`]);
  let n = chooseItemSequence(prefix, existing.map((r) => str(r.code)), num(cats[0].next_no) || 1);
  for (let i = 0; i < 50; i++) {
    const code = formatItemCode(prefix, n);
    const clash = await sql.query<{ id: string }>("select id from items where lower(coalesce(code,'')) = lower($1)", [code]);
    n += 1;
    if (clash[0]) continue;
    await sql.query("update inventory_categories set next_no = greatest(next_no, $1) where id = $2", [n, categoryId]);
    return code;
  }
  throw new Error("Could not assign an item code");
}

export async function ensureItemUnitSchema(sql: Sql) {
  await onceSchema(sql, "item-units", () => applyItemUnitSchema(sql));
}

async function applyItemUnitSchema(sql: Sql) {
  await sql.query(`create table if not exists item_units (
    id text primary key,
    company_id text not null default 'company',
    item_id text not null,
    unit_code text not null,
    factor_to_base numeric not null,
    is_base boolean not null default false,
    active boolean not null default true,
    sales_price numeric,
    purchase_price numeric,
    created_at timestamptz not null default now(),
    retired_at timestamptz
  )`).catch(keepGoingOnlyIfExists);
  await sql.query(
    "create unique index if not exists item_units_active_uidx on item_units (item_id, upper(unit_code)) where retired_at is null",
  ).catch(keepGoingOnlyIfExists);
  await sql.query("alter table items add column if not exists default_sales_unit text").catch(keepGoingOnlyIfExists);
  await sql.query("alter table items add column if not exists default_purchase_unit text").catch(keepGoingOnlyIfExists);
  for (const table of LINE_UNIT_TABLES) {
    await sql.query(`alter table ${table} add column if not exists unit_label text`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists unit_factor numeric`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists base_qty numeric`).catch(keepGoingOnlyIfExists);
  }
  await sql.query(
    `insert into item_units (id, company_id, item_id, unit_code, factor_to_base, is_base, active)
     select 'base-' || id, 'company', id, unit, 1, true, true
     from items
     where coalesce(unit, '') <> ''
       and not exists (
         select 1 from item_units u
         where u.item_id = items.id and u.is_base = true and u.retired_at is null
       )`,
  ).catch(keepGoingOnlyIfExists);
}

export async function ensureItemCatalog(sql: Sql) {
  await onceSchema(sql, "item-catalog", () => applyItemCatalog(sql));
}

async function applyItemCatalog(sql: Sql) {
  await sql.query("alter table items add column if not exists is_assembly boolean not null default false");
  await sql.query(`create table if not exists inventory_categories (
    id text primary key,
    name text not null,
    prefix text not null,
    next_no integer not null default 1,
    is_active boolean not null default true,
    created_at timestamptz not null default now()
  )`).catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists inventory_categories_prefix_uidx on inventory_categories (upper(prefix))").catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists inventory_categories_name_uidx on inventory_categories (upper(name))").catch(keepGoingOnlyIfExists);
  await sql.query(`create table if not exists inventory_units (
    id text primary key,
    name text not null,
    code text not null,
    is_active boolean not null default true,
    created_at timestamptz not null default now()
  )`).catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists inventory_units_code_uidx on inventory_units (upper(code))").catch(keepGoingOnlyIfExists);
  await sql.query("alter table items add column if not exists category_id text").catch(keepGoingOnlyIfExists);
  await sql.query("alter table settings add column if not exists allow_manual_item_code boolean not null default false").catch(keepGoingOnlyIfExists);
  for (const table of DOC_UNIT_TABLES) {
    await sql.query(`alter table ${table} add column if not exists unit_label text`).catch(keepGoingOnlyIfExists);
  }
  await ensureItemUnitSchema(sql);
  for (const cat of DEFAULT_CATEGORIES) {
    await sql.query(
      `insert into inventory_categories (id, name, prefix, next_no)
       select $1, $2, $3, 1
       where not exists (select 1 from inventory_categories where upper(prefix) = upper($3))`,
      [`cat-${cat.prefix.toLowerCase()}`, cat.name, cat.prefix],
    ).catch(keepGoingOnlyIfExists);
  }
  for (const unit of DEFAULT_UNITS) {
    await sql.query(
      `insert into inventory_units (id, name, code)
       select $1, $2, $3
       where not exists (select 1 from inventory_units where upper(code) = upper($3))`,
      [`unit-${unit.code.toLowerCase()}`, unit.name, unit.code],
    ).catch(keepGoingOnlyIfExists);
  }
  try {
    const cats = await sql.query<{ id: string; prefix: string; next_no: number }>("select id, prefix, next_no from inventory_categories");
    const codes = await sql.query<{ code: string }>("select code from items where coalesce(code,'') <> ''");
    const list = codes.map((r) => str(r.code));
    for (const cat of cats) {
      const n = nextSequence(cat.prefix, list);
      if (n > num(cat.next_no)) {
        await sql.query("update inventory_categories set next_no = $1 where id = $2 and next_no < $1", [n, cat.id]);
      }
    }
  } catch {
    /* catalog not ready */
  }
  await ensureDocParentIndexes(sql); // Fix 711
  for (const table of DOC_UNIT_TABLES) {
    // Fix 704: a small index of only the lines that still have no unit label, so this check reads those lines instead of every
    // document line each time the books open. Same update, same result; the index is built once and stays tiny.
    await sql.query(`create index if not exists ${table}_unit_blank_idx on ${table} (item_id) where coalesce(unit_label, '') = ''`)
      .catch(() => undefined); // only a speed-up: if it cannot be made, the update below still runs as before
    await sql.query(
      `update ${table} as line set unit_label = it.unit
       from items it
       where line.item_id = it.id and coalesce(line.unit_label, '') = '' and coalesce(it.unit, '') <> ''`,
    ).catch(keepGoingOnlyIfExists);
  }
}
