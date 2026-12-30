import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { applyStockIn, applyStockOut, reverseStockRef } from "./stock.ts";
import { importedLineAction, repairImportedStockLinks } from "./cwv-stock-link.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dbs = new Set<PGlite>();
afterEach(async () => {
  const list = [...dbs];
  dbs.clear();
  await Promise.all(list.map((db) => db.close()));
});

async function books(method: "FIFO" | "MOVING_AVERAGE") {
  const db = new PGlite();
  dbs.add(db);
  const dir = join(ROOT, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, file), "utf8"));
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  await db.query("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
  await db.query("alter table settings add column if not exists stock_valuation_method text");
  await db.query("update settings set stock_valuation_method = $1 where id = 'company'", [method]);
  await db.query("insert into items (id, name, unit, cost_price, stock_qty, is_service) values ('p777', 'ANTISCALANT P777', 'CAN', 0, 0, false)");
  await db.query("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Customer')");
  await db.query("insert into suppliers (id, supplier_code, name) values ('s1', 'S1', 'Supplier')");
  return { db, sql };
}
const qty = async (db: PGlite) => Number((await db.query<{ q: number }>("select stock_qty as q from items where id = 'p777'")).rows[0]!.q);
const layersLeft = async (db: PGlite) =>
  Number((await db.query<{ q: number }>("select coalesce(sum(qty_left), 0)::float as q from stock_layers where item_id = 'p777'")).rows[0]!.q);

/** Books as the vyb import left them before Fix 318: stock lines with source "vyb migration" and no document id. */
async function oldImport(db: PGlite, sql: Sql) {
  await db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, total_amount, notes) values ('b1', '1536', '2026-01-08', 's1', 1400, 'vyb migration')");
  await applyStockIn(sql, "p777", 30, 66.67, "1536", "2026-01-08", "vyb migration");
  await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount, notes) values ('i49', '2026/49', '2026-05-24', 'c1', 1300, 'vyb migration')");
  await applyStockOut(sql, "p777", 10, "2026/49", "2026-05-24", "vyb migration");
  await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount, notes) values ('i51', '2026/51', '2026-06-03', 'c1', 600, 'vyb migration')");
  await applyStockOut(sql, "p777", 3, "2026/51", "2026-06-03", "vyb migration");
}
/** What saveInvoice does with the stock when an invoice is saved again. */
async function resave(sql: Sql, no: string, id: string, n: number) {
  await reverseStockRef(sql, no, "Tax invoice", id);
  await applyStockOut(sql, "p777", n, no, "2026-05-24", "Tax invoice", { sourceType: "Tax invoice", sourceId: id });
  await sql.query("insert into audit_logs(id,action,entity_type,entity_id,amount) values($1,'UPDATE_INVOICE','Invoice',$2,1)", [`resave-${id}`, id]);
}

for (const method of ["FIFO", "MOVING_AVERAGE"] as const) {
  test(`Fix 318 (${method}): a re-saved imported invoice moved the stock twice; the repair puts the left-over line back`, async () => {
    const { db, sql } = await books(method);
    await oldImport(db, sql);
    assert.equal(await qty(db), 17);
    await resave(sql, "2026/49", "i49", 10);
    assert.equal(await qty(db), 7, "the bug: the imported line of 2026/49 stayed behind");

    const r = await repairImportedStockLinks(sql);
    assert.equal(r.undone, 1);
    assert.equal(r.linked, 2, "the bill line and the other invoice line are linked");
    assert.equal(r.left, 0);
    assert.equal(await qty(db), 17, "30 bought - 10 - 3 sold");
    if (method === "FIFO") assert.equal(await layersLeft(db), 17, "FIFO layers agree with the item quantity");
    const sources = (await db.query<{ t: string; n: number }>("select source_type as t, count(*)::int as n from stock_movements group by 1 order by 1")).rows;
    assert.deepEqual(sources, [{ t: "Purchase", n: 1 }, { t: "Tax invoice", n: 2 }]);

    // Linked now: saving 2026/51 again or deleting it no longer leaves anything behind.
    await resave(sql, "2026/51", "i51", 3);
    assert.equal(await qty(db), 17);
    await reverseStockRef(sql, "2026/51", "Tax invoice", "i51");
    assert.equal(await qty(db), 20);
    if (method === "FIFO") assert.equal(await layersLeft(db), 20);

    const again = await repairImportedStockLinks(sql);
    assert.deepEqual([again.linked, again.undone, again.left], [0, 0, 0], "runs once, then finds nothing");
  });
}

test("Fix 318: a line whose number matches no single document is left alone", async () => {
  const { db, sql } = await books("FIFO");
  await applyStockIn(sql, "p777", 5, 70, "999", "2026-01-01", "vyb migration");
  const r = await repairImportedStockLinks(sql);
  assert.deepEqual([r.linked, r.undone, r.left], [0, 0, 1]);
  assert.equal(await qty(db), 5);
  assert.equal(importedLineAction([], false), "leave");
  assert.equal(importedLineAction(["a", "b"], true), "leave");
  assert.equal(importedLineAction(["a"], false), "link");
  assert.equal(importedLineAction(["a"], true), "undo");
});
