import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { applyStockIn, applyStockOut, reverseStockRef } from "./stock.ts";
import { repairImportedStockLinks } from "./cwv-stock-link.ts";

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
  await db.query("insert into items (id, name, unit, cost_price, stock_qty, is_service) values ('p777', 'ANTISCALANT P777', 'CAN', 0, 0, false), ('pb', 'ITEM B', 'PCS', 0, 0, false)");
  await db.query("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Customer')");
  await db.query("insert into suppliers (id, supplier_code, name) values ('s1', 'S1', 'Supplier')");
  return { db, sql };
}


const qtyOf = async (db: PGlite, id: string) => Number((await db.query<{ q: number }>("select stock_qty as q from items where id = $1", [id])).rows[0]!.q);

/** Audit 2026-11-14: an old import with TWO stock lines on one invoice and on one bill, nothing saved again. */
async function multiLineImport(db: PGlite, sql: Sql) {
  await db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, total_amount, notes) values ('b0', 'OPEN', '2026-01-01', 's1', 1, 'vyb migration')");
  await applyStockIn(sql, "p777", 10, 5, "OPEN", "2026-01-01", "vyb migration");
  await applyStockIn(sql, "pb", 10, 5, "OPEN", "2026-01-01", "vyb migration");
  await db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, total_amount, notes) values ('b2', 'B-2', '2026-02-01', 's1', 1, 'vyb migration')");
  await applyStockIn(sql, "p777", 2, 5, "B-2", "2026-02-01", "vyb migration");
  await applyStockIn(sql, "pb", 3, 5, "B-2", "2026-02-01", "vyb migration");
  await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount, notes) values ('i2', 'I-2', '2026-03-01', 'c1', 1, 'vyb migration')");
  await applyStockOut(sql, "p777", 4, "I-2", "2026-03-01", "vyb migration");
  await applyStockOut(sql, "pb", 5, "I-2", "2026-03-01", "vyb migration");
}

for (const method of ["FIFO", "MOVING_AVERAGE"] as const) {
  test(`Fix 323 (${method}): every line of a multi-line imported invoice and bill is linked, none is undone`, async () => {
    const { db, sql } = await books(method);
    await multiLineImport(db, sql);
    assert.deepEqual([await qtyOf(db, "p777"), await qtyOf(db, "pb")], [8, 8]);
    const r = await repairImportedStockLinks(sql);
    assert.deepEqual([r.linked, r.undone, r.left], [6, 0, 0], JSON.stringify(r));
    assert.deepEqual([await qtyOf(db, "p777"), await qtyOf(db, "pb")], [8, 8], "stock unchanged by the repair");
    const counts = (await db.query<{ sid: string; n: number }>("select source_id as sid, count(*)::int as n from stock_movements group by 1 order by 1")).rows;
    assert.deepEqual(counts, [{ sid: "b0", n: 2 }, { sid: "b2", n: 2 }, { sid: "i2", n: 2 }]);
    const again = await repairImportedStockLinks(sql);
    assert.deepEqual([again.linked, again.undone, again.left], [0, 0, 0]);
  });

  test(`Fix 323 (${method}): a multi-line invoice that WAS saved again still loses all its left-over lines`, async () => {
    const { db, sql } = await books(method);
    await multiLineImport(db, sql);
    await reverseStockRef(sql, "I-2", "Tax invoice", "i2");
    await applyStockOut(sql, "p777", 4, "I-2", "2026-03-01", "Tax invoice", { sourceType: "Tax invoice", sourceId: "i2" });
    await applyStockOut(sql, "pb", 5, "I-2", "2026-03-01", "Tax invoice", { sourceType: "Tax invoice", sourceId: "i2" });
    await sql.query("insert into audit_logs(id,action,entity_type,entity_id,amount) values('resave-i2','UPDATE_INVOICE','Invoice','i2',1)");
    const r = await repairImportedStockLinks(sql);
    assert.equal(r.left, 0);
    assert.deepEqual([await qtyOf(db, "p777"), await qtyOf(db, "pb")], [8, 8]);
    const lines = (await db.query<{ n: number }>("select count(*)::int as n from stock_movements where source_id = 'i2'")).rows[0]!.n;
    assert.equal(lines, 2, "only the two lines of the re-save count for the invoice");
  });
}
