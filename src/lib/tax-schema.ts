import type { Sql } from "@/lib/db";
import { keepGoingOnlyIfExists, onceSchema } from "@/lib/schema-ready";

const SEED = [
  { id: "tax-vat5", name: "VAT@5%", rate: 5, isDefault: true },
  { id: "tax-exempt", name: "Exempt", rate: 0, isDefault: false },
  { id: "tax-zero", name: "VAT 0%", rate: 0, isDefault: false },
] as const;

export async function ensureTaxRates(sql: Sql) {
  await onceSchema(sql, "tax-rates", () => applyTaxRates(sql));
}

async function applyTaxRates(sql: Sql) {
  await sql.query(`create table if not exists tax_rates (
    id text primary key,
    name text not null,
    rate double precision not null default 0,
    type text not null default 'Other',
    is_default boolean not null default false,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`).catch(keepGoingOnlyIfExists);
  await sql.query("create unique index if not exists tax_rates_name_uidx on tax_rates (upper(name))").catch(keepGoingOnlyIfExists);
  // Fix 646: tax code fields (General companies; empty for others)
  for (const col of ["code text", "label text", "category text", "scope text", "authority text", "exempt_reason text", "valid_from date", "valid_to date"]) {
    await sql.query(`alter table tax_rates add column if not exists ${col}`).catch(keepGoingOnlyIfExists);
  }
  await sql.query(`create table if not exists tax_groups (
    id text primary key,
    name text not null,
    rate_ids text not null default '[]',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`).catch(keepGoingOnlyIfExists);
  for (const table of ["invoices", "proformas", "quotations", "purchases"]) {
    await sql.query(`alter table ${table} add column if not exists vat_rate_pct double precision`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists tax_rate_id text`).catch(keepGoingOnlyIfExists);
  }
  for (const table of ["invoice_items", "proforma_items", "quotation_items", "purchase_items", "purchase_order_items"]) {
    await sql.query(`alter table ${table} add column if not exists tax_rate_id text`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists tax_rate_name text`).catch(keepGoingOnlyIfExists);
    await sql.query(`alter table ${table} add column if not exists tax_rate_value double precision`).catch(keepGoingOnlyIfExists);
  }
  await sql.query("alter table settings add column if not exists place_of_supply boolean not null default false").catch(keepGoingOnlyIfExists);
  const count = await sql.query<{ n: number }>("select count(*)::int as n from tax_rates").catch(() => [{ n: 1 }]);
  if (Number(count[0]?.n || 0) > 0) return;
  // Fix 639: the UAE rates are only for UAE books (old books have no regime = UAE). India and General companies write their own list
  // (a General company with no tax has none), so an empty list there stays empty.
  const regime = await sql.query<{ r: string | null }>("select to_jsonb(s) ->> 'tax_regime' as r from settings s where id = 'company'").catch(() => []);
  const own = String(regime[0]?.r || "").trim().toUpperCase();
  if (own && own !== "AE") return;
  for (const row of SEED) {
    await sql.query(
      `insert into tax_rates (id, name, rate, type, is_default, is_active)
       values ($1,$2,$3,'Other',$4,true)
       on conflict (id) do nothing`,
      [row.id, row.name, row.rate, row.isDefault],
    ).catch(keepGoingOnlyIfExists);
  }
}

/**
 * Fix 487 (migration 0125): the VAT-inclusive rate typed on a sales line (unit_price_incl) and the discount typed including VAT
 * (discount_incl). Nullable and additive: null = an ordinary line / discount, so every older document reads as before.
 * Runs before a save's transaction (applyLineTaxes), only for documents that need it.
 */
export async function ensureInclVatSchema(sql: Sql) {
  await onceSchema(sql, "incl-vat-gross", async () => {
    for (const table of ["invoice_items", "proforma_items", "quotation_items"]) {
      await sql.query(`alter table ${table} add column if not exists unit_price_incl double precision`).catch(keepGoingOnlyIfExists);
    }
    for (const table of ["invoices", "proformas", "quotations"]) {
      await sql.query(`alter table ${table} add column if not exists discount_incl double precision`).catch(keepGoingOnlyIfExists);
    }
  });
}
