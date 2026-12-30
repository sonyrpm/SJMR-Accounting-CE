import type { Sql } from "@/lib/db";

/** Convenience tables only. No company id, and nothing here is a ledger. */
export async function ensurePosBarcode(sql: Sql) {
  await sql.query("alter table settings add column if not exists pos_prefs text not null default '{}'").catch(() => undefined);
  await sql.query("alter table settings add column if not exists barcode_prefs text not null default '{}'").catch(() => undefined);
  await sql.query(`create table if not exists barcode_label_presets (
    id text primary key,
    field text not null,
    value text not null,
    last_used_at timestamptz not null default now()
  )`).catch(() => undefined);
  await sql.query("create unique index if not exists barcode_label_presets_field_value_uidx on barcode_label_presets (field, value)").catch(() => undefined);
  await sql.query(`create table if not exists barcode_print_log (
    id text primary key,
    item_id text,
    item_code text,
    labels_printed integer not null default 0,
    printed_by text,
    printed_at timestamptz not null default now()
  )`).catch(() => undefined);
  await sql.query(`create table if not exists pos_sale_requests (
    request_key text primary key,
    invoice_id text not null,
    invoice_no text,
    receipt_id text,
    receipt_no text,
    tendered double precision not null default 0,
    applied double precision not null default 0,
    change_amount double precision not null default 0,
    created_at timestamptz not null default now()
  )`).catch(() => undefined);
}
