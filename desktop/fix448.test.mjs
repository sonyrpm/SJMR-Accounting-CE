// Fix 448: Companies > Move to PostgreSQL stopped with 'could not create unique index "inventory_adjustments_ref_uidx"'
// when a deleted adjustment number had been used again. The feature schema now keeps only the active-number index.
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { ensureStockFeatureTables } from "./feature-schema.mjs";

test("feature schema accepts a deleted adjustment number that was used again, and still refuses two live ones", async () => {
  const db = new PGlite();
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  await db.exec("create table settings (id text primary key); create table items (id text primary key); create table stock_movements (id text primary key); create table vouchers (id text primary key)");
  await ensureStockFeatureTables(sql).catch(() => {});
  await db.exec("drop index if exists inventory_adjustments_ref_uidx; drop index if exists inventory_adjustments_active_ref_uidx");
  const need = (await db.query(
    "select column_name, data_type from information_schema.columns where table_name = 'inventory_adjustments' and is_nullable = 'NO' and column_default is null and column_name not in ('id','reference_no','status')",
  )).rows;
  const row = (id, status) => {
    const cols = ["id", "reference_no", "status", ...need.map((c) => c.column_name)];
    const vals = [id, "ADJ-0001", status, ...need.map((c) => (/date/.test(c.data_type) ? "2026-11-23" : /int|double|numeric/.test(c.data_type) ? 0 : "x"))];
    return db.query(`insert into inventory_adjustments (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, vals);
  };
  await row("a1", "DELETED");
  await row("a2", "POSTED");
  await ensureStockFeatureTables(sql);
  const names = (await db.query("select indexname from pg_indexes where tablename = 'inventory_adjustments'")).rows.map((r) => r.indexname);
  assert.ok(!names.includes("inventory_adjustments_ref_uidx"));
  assert.ok(names.includes("inventory_adjustments_active_ref_uidx"));
  await assert.rejects(() => row("a3", "POSTED"), /duplicate key/);
  await db.close();
});
