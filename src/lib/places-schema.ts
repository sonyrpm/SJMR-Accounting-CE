import type { Sql } from "@/lib/db";
import { UAE_PLACES } from "@/lib/places";
import { keepGoingOnlyIfExists, onceSchema } from "@/lib/schema-ready";
import { readSavedRegime } from "@/lib/tax/profile";
import { packSeed, type SeedPlace } from "@/lib/tax/seed";

const DOC_TABLES = ["invoices", "proformas", "quotations", "delivery_notes", "credit_notes", "debit_notes"] as const;

/** `regime` is for a company that is not the open one yet (a new company being filled); empty = the open company's. */
export async function ensurePlaces(sql: Sql, regime?: string) {
  await onceSchema(sql, "places", () => applyPlaces(sql, regime));
}

/** The places a new company of a regime starts with: the pack's own list (emirates, states), the UAE list for a regime without one. Empty = the default country. */
export function startingPlaces(regime?: string): SeedPlace[] {
  const seed = packSeed(regime);
  return seed ? seed.places : UAE_PLACES.map((p) => ({ id: p.id, name: p.name, code: p.code, sort: p.sort }));
}

async function applyPlaces(sql: Sql, regime?: string) {
  // The company's own country, read from its books (the open company's regime is not primed yet while books are repaired,
  // and a new company is filled while another one is open).
  const own = regime || (await readSavedRegime(sql));
  await sql.query(`create table if not exists places_of_supply (
    id text primary key,
    name text not null,
    code text,
    is_active boolean not null default true,
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`).catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists places_of_supply_name_uidx on places_of_supply (upper(name))").catch(keepGoingOnlyIfExists);
  await sql.query("alter table places_of_supply add column if not exists is_default boolean not null default false").catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists places_one_default_uidx on places_of_supply (is_default) where is_default = true").catch(keepGoingOnlyIfExists);
  for (const table of DOC_TABLES) {
    await sql.query(`alter table ${table} add column if not exists place_of_supply_id text`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists place_of_supply_name text`).catch(keepGoingOnlyIfExists);
  }
  await sql.query("alter table customers add column if not exists place_of_supply_id text").catch(keepGoingOnlyIfExists);
  await sql.query("alter table suppliers add column if not exists place_of_supply_id text").catch(keepGoingOnlyIfExists);
  const count = await sql.query<{ n: number }>("select count(*)::int as n from places_of_supply").catch(() => [{ n: 1 }]);
  if (Number(count[0]?.n || 0) > 0) return;
  for (const row of startingPlaces(own)) {
    await sql.query(
      `insert into places_of_supply (id, name, code, is_active, sort_order)
       values ($1,$2,$3,$4,$5)
       on conflict (id) do nothing`,
      [row.id, row.name, row.code, row.active !== false, row.sort],
    ).catch(keepGoingOnlyIfExists);
  }
}

/**
 * UAE: the emirate named in the company address becomes the default Place of Supply while no default is chosen yet, so the first
 * invoice is not refused for a missing place. Only when exactly one place name is found in the address; a default someone chose is
 * never replaced. Returns true when it set one.
 */
export async function defaultPlaceFromAddress(sql: Sql, address: string): Promise<boolean> {
  const text = String(address || "").trim().toLowerCase();
  if (!text) return false;
  const has = await sql.query<{ n: number }>("select count(*)::int as n from places_of_supply where is_default = true");
  if (Number(has[0]?.n || 0) > 0) return false;
  const rows = await sql.query<{ id: string; name: string }>("select id, name from places_of_supply where is_active = true order by sort_order");
  const found = rows.filter((r) => r.name && text.includes(String(r.name).trim().toLowerCase()));
  if (found.length !== 1) return false;
  const done = await sql.query<{ id: string }>("update places_of_supply set is_default = true, updated_at = now() where id = $1 returning id", [found[0].id]);
  return done.length > 0;
}

/**
 * The company's own state becomes the default Place of Supply while no default is chosen yet (India: sales inside the
 * company's state are the common case). Never replaces a default someone chose. Returns true when it set one.
 */
export async function defaultPlaceFromState(sql: Sql, stateCode: string): Promise<boolean> {
  const code = String(stateCode || "").trim();
  if (!code) return false;
  const has = await sql.query<{ n: number }>("select count(*)::int as n from places_of_supply where is_default = true");
  if (Number(has[0]?.n || 0) > 0) return false;
  const rows = await sql.query<{ id: string }>("update places_of_supply set is_default = true, updated_at = now() where id = (select id from places_of_supply where code = $1 and is_active = true order by sort_order limit 1) returning id", [code]);
  return rows.length > 0;
}
