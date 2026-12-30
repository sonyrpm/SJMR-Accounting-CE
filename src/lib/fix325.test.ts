import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { applyStockIn, applyStockOut } from "./stock.ts";
import { repairImportedStockLinks } from "./cwv-stock-link.ts";
import { ensureBooksReady } from "./ensure-seed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

async function fixture(method: "FIFO" | "MOVING_AVERAGE", purchase = false, repeated = false) {
  const db = new PGlite();
  for (const file of readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(ROOT, "migrations", file), "utf8"));
  }
  const sql = { async query<T>(q: string, p: unknown[] = []): Promise<T[]> { return (await db.query<T>(q, p)).rows; } } as unknown as Sql;
  await db.exec("insert into settings(id,company_name) values('company','Synthetic repair check'); alter table settings add column if not exists stock_valuation_method text");
  await sql.query("update settings set stock_valuation_method=$1", [method]);
  await db.exec("insert into items(id,name,unit,stock_qty,cost_price,is_service) values('a','Item A','NOS',0,0,false),('b','Item B','NOS',0,0,false)");
  await db.exec("insert into customers(id,customer_code,name) values('c','C1','Example'); insert into suppliers(id,supplier_code,name) values('s','S1','Example')");
  await applyStockIn(sql, "a", 10, 10, "OPEN-A", "2026-10-01", "Opening");
  await applyStockIn(sql, "b", 10, 10, "OPEN-B", "2026-10-01", "Opening");
  const second = repeated ? "a" : "b";
  if (purchase) {
    await db.exec("insert into purchases(id,purchase_no,purchase_date,supplier_id,total_amount) values('doc','CHECK-1','2026-11-01','s',50)");
    await applyStockIn(sql, "a", 2, 10, "CHECK-1", "2026-11-01", "vyb migration");
    await applyStockIn(sql, second, 3, 10, "CHECK-1", "2026-11-01", "vyb migration");
  } else {
    await db.exec("insert into invoices(id,invoice_no,invoice_date,customer_id,total_amount) values('doc','CHECK-1','2026-11-01','c',50)");
    await applyStockOut(sql, "a", 2, "CHECK-1", "2026-11-01", "vyb migration");
    await applyStockOut(sql, second, 3, "CHECK-1", "2026-11-01", "vyb migration");
  }
  return { db, sql, second, source: purchase ? "Purchase" : "Tax invoice", table: purchase ? "purchases" : "invoices", column: purchase ? "purchase_no" : "invoice_no" };
}

const quantities = async (sql: Sql) => sql.query("select id,stock_qty::float as quantity from items order by id");
const legacyCount = async (sql: Sql) => Number((await sql.query<{ n: number }>("select count(*)::int n from stock_movements where reference='CHECK-1' and source_type='vyb migration' and coalesce(source_id,'')=''")).at(0)?.n);

for (const method of ["FIFO", "MOVING_AVERAGE"] as const) {
  for (const purchase of [false, true]) {
    test(`Fix 325 ${method} ${purchase ? "bill" : "invoice"}: interruption rolls back every link; retry keeps all stock`, async () => {
      const { db, sql, table, column } = await fixture(method, purchase);
      try {
        const before = await quantities(sql);
        let lookups = 0;
        const interrupted = { query: async (q: string, p: unknown[] = []) => {
          if (q === `select id from ${table} where ${column} = $1` && ++lookups === 2) throw new Error("Interrupted repair after first link");
          return sql.query(q, p);
        } } as unknown as Sql;
        await assert.rejects(repairImportedStockLinks(interrupted), /Interrupted repair after first link/);
        assert.equal(await legacyCount(sql), 2, "the first link must roll back with the interrupted repair");
        assert.deepEqual(await quantities(sql), before);
        const retried = await repairImportedStockLinks(sql);
        assert.deepEqual([retried.linked, retried.undone, retried.left], [2, 0, 0]);
        assert.deepEqual(await quantities(sql), before);
        const again = await repairImportedStockLinks(sql);
        assert.deepEqual([again.linked, again.undone, again.left], [0, 0, 0]);
      } finally { await db.close(); }
    });

    test(`Fix 325 ${method} ${purchase ? "bill" : "invoice"}: an older partial repair of repeated items is left for review`, async () => {
      const { db, sql, source } = await fixture(method, purchase, true);
      try {
        const before = await quantities(sql);
        const [first] = await sql.query<{ id: string }>("select id from stock_movements where reference='CHECK-1' order by id limit 1");
        await sql.query("update stock_movements set source_type=$1,source_id='doc' where id=$2", [source, first.id]);
        await sql.query("insert into audit_logs(id,action,entity_type,entity_id,notes) values('note-only',$1,$2,'doc','Saved with no accounting change')", [purchase ? "UPDATE_PURCHASE" : "UPDATE_INVOICE", purchase ? "Purchase" : "Invoice"]);
        const result = await repairImportedStockLinks(sql);
        assert.deepEqual([result.linked, result.undone, result.left], [0, 0, 1]);
        assert.match(result.notes.join(" "), /review|audit/i);
        assert.deepEqual(await quantities(sql), before);
        assert.equal(await legacyCount(sql), 1);
      } finally { await db.close(); }
    });

    test(`Fix 325 ${method} ${purchase ? "bill" : "invoice"}: a proved accounting re-save still removes genuine duplicate movements`, async () => {
      const { db, sql, second, source } = await fixture(method, purchase);
      try {
        const before = await quantities(sql);
        if (purchase) {
          await applyStockIn(sql, "a", 2, 10, "CHECK-1", "2026-11-01", source, true, { sourceType: source, sourceId: "doc" });
          await applyStockIn(sql, second, 3, 10, "CHECK-1", "2026-11-01", source, true, { sourceType: source, sourceId: "doc" });
        } else {
          await applyStockOut(sql, "a", 2, "CHECK-1", "2026-11-01", source, { sourceType: source, sourceId: "doc" });
          await applyStockOut(sql, second, 3, "CHECK-1", "2026-11-01", source, { sourceType: source, sourceId: "doc" });
        }
        await sql.query("insert into audit_logs(id,action,entity_type,entity_id,amount) values('accounting-save',$1,$2,'doc',50)", [purchase ? "UPDATE_PURCHASE" : "UPDATE_INVOICE", purchase ? "Purchase" : "Invoice"]);
        const result = await repairImportedStockLinks(sql);
        assert.deepEqual([result.linked, result.undone, result.left], [0, 2, 0]);
        assert.deepEqual(await quantities(sql), before);
        assert.equal(Number((await sql.query<{ n: number }>("select count(*)::int n from stock_movements where reference='CHECK-1'")).at(0)?.n), 2);
      } finally { await db.close(); }
    });
  }
}

test("Fix 325: a failed repair rejects readiness and does not write a completed schema stamp", async () => {
  const { db, sql } = await fixture("FIFO");
  const globals = globalThis as { __awBooksReadyJob__?: Promise<void> };
  delete globals.__awBooksReadyJob__;
  try {
    const before = await quantities(sql);
    const interrupted = { query: async (q: string, p: unknown[] = []) => {
      if (q === "select id from invoices where invoice_no = $1") throw new Error("Interrupted repair in readiness");
      return sql.query(q, p);
    } } as unknown as Sql;
    await assert.rejects(ensureBooksReady(interrupted, { empty: true }), /Interrupted repair in readiness/);
    assert.equal((await sql.query<{ stamp: string }>("select coalesce(schema_stamp,'') as stamp from settings where id='company'")).at(0)?.stamp, "");
    assert.equal(globals.__awBooksReadyJob__, undefined, "another readiness attempt must remain possible");
    assert.deepEqual((await quantities(sql)).filter((r) => r.id === "a" || r.id === "b"), before, "readiness defaults must not change the affected stock");
    assert.equal(await legacyCount(sql), 2);
  } finally { delete globals.__awBooksReadyJob__; await db.close(); }
});
