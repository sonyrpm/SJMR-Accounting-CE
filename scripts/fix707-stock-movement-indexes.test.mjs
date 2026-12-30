// Fix 707: stock_movements gets indexes for the stock reports' order and for per-item reads. Same rows in the same order.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const stock = readFileSync("src/lib/stock.ts", "utf8");
const reports = readFileSync("src/lib/server/stock-reports.ts", "utf8");

test("the indexes are made with the stock schema and a failure is harmless", () => {
  const apply = stock.slice(stock.indexOf("async function applyStockSchema"), stock.indexOf("export async function ensureStockSchema"));
  assert.match(apply, /Fix 707/);
  assert.match(apply, /create index if not exists stock_movements_item_order_idx on stock_movements \(item_id, move_date, created_at, id\)/);
  assert.match(apply, /create index if not exists stock_movements_order_idx on stock_movements \(move_date, created_at, id\)/);
  assert.match(apply, /await sql\.query\(ddl\)\.catch\(\(\) => undefined\);/);
  assert.match(reports, /from stock_movements where item_id = \$1 \$\{order\}/);
  assert.match(reports, /const order = "order by move_date, created_at, id";/);
  assert.match(reports, /from stock_movements \$\{order\}/);
});

test("same rows and order with the indexes, including null dates and ties", async () => {
  const db = new PGlite();
  await db.exec(`create table stock_movements (id text primary key, item_id text, move_date date, created_at timestamptz, quantity double precision);
    insert into stock_movements select 'm'||g, case when g%11=0 then null else 'it'||(g%5) end, case when g%13=0 then null else date '2026-01-01' + (g%9) end,
      case when g%7=0 then null else timestamp '2026-01-01' + (g%3||' hours')::interval end, g from generate_series(1,400) g;`);
  const read = async () => [
    (await db.query("select id from stock_movements order by move_date, created_at, id")).rows.map((r) => r.id),
    (await db.query("select id from stock_movements where item_id = $1 order by move_date, created_at, id", ["it3"])).rows.map((r) => r.id),
    (await db.query("select count(*)::int as n from stock_movements where item_id = $1", ["it2"])).rows[0].n,
  ];
  const before = await read();
  await db.exec("create index if not exists stock_movements_item_order_idx on stock_movements (item_id, move_date, created_at, id); create index if not exists stock_movements_order_idx on stock_movements (move_date, created_at, id); set enable_seqscan = off; set enable_sort = off;");
  assert.deepEqual(await read(), before);
  await db.close();
});
