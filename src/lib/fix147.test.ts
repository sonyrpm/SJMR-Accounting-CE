import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { assertYearOpen } from "./year-open.ts";
import { ensureLiveVoucherColumns } from "./journal.ts";
import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url))
    .filter((n) => /^\d+.*\.sql$/.test(n))
    .sort())
    await db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) =>
      JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows, (_, v) => (typeof v === "bigint" ? Number(v) : v))),
  } as unknown as Sql;
  await ensureFeatureTables(sql);
  await ensureLiveVoucherColumns(sql);
  await sql.query("insert into settings(id,company_name) values('company','Fix 147 test') on conflict(id) do nothing");
  await sql.query("insert into accounts(id,code,name,type) values('9000','9000','9000','EQUITY') on conflict(code) do nothing");
  await sql.query("update year_end_config set enabled=true,confirmed=true,first_date='2023-01-01',equity_code='9000' where id='company'");
  return { db, sql };
}

async function fails(db: PGlite, query: string, pattern: RegExp) {
  try {
    await db.exec(query);
    return false;
  } catch (err) {
    assert.match(String((err as Error).message), pattern);
    return true;
  }
}

test("H2: stock bought in the open year can cost an old sale; only its cost columns and open-year allocations pass", async () => {
  const { db } = await books();
  try {
    await db.exec(`
      insert into items(id,code,name,stock_qty,cost_price) values('it1','I1','Item',0,0);
      insert into stock_movements(id,item_id,type,quantity,move_date,unit_cost,cost_amount) values('m1','it1','OUT',3,'2025-12-20',0,0);
      insert into stock_layers(id,item_id,layer_date,seq,qty_in,qty_left,unit_cost,value_left) values('l-old','it1','2025-03-01',1,5,5,10,50),('l-new','it1','2026-03-01',2,5,5,10,50);
      insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('2025-01-01','2025-01-01','2025-12-31','CLOSED',1,'c');`);
    await db.exec("update stock_movements set cost_amount=30,unit_cost=10 where id='m1'");
    assert.equal(await fails(db, "update stock_movements set quantity=4 where id='m1'", /is closed/), true);
    assert.equal(await fails(db, "update stock_movements set move_date='2026-01-01' where id='m1'", /is closed/), true);
    await db.exec("insert into stock_alloc(id,item_id,issue_ref,issue_move_id,layer_id,qty,unit_cost,value) values('a1','it1','INV-1','m1','l-new',3,10,30)");
    assert.equal(await fails(db, "insert into stock_alloc(id,item_id,issue_ref,issue_move_id,layer_id,qty,unit_cost,value) values('a2','it1','INV-1','m1','l-old',3,10,30)", /is closed/), true);
  } finally {
    await db.close();
  }
});

test("M7: a closed year is reopened or closed only together with its Year-End run; periods cannot be rewritten or deleted", async () => {
  const { db } = await books();
  try {
    await db.exec("insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('2025-01-01','2025-01-01','2025-12-31','CLOSED',1,'c1')");
    await db.exec("insert into year_end_runs(id,request_key,start_date,end_date,revision,action,equity_code,backup_ref,snapshot,actor) values('c1','k1','2025-01-01','2025-12-31',1,'CLOSE','9000','b','{}','u')");
    assert.equal(await fails(db, "update year_end_periods set status='REOPENED' where id='2025-01-01'", /only be reopened or closed through Year-End Closing/), true);
    assert.equal(await fails(db, "update year_end_periods set end_date='2025-06-30' where id='2025-01-01'", /cannot be rewritten/), true);
    assert.equal(await fails(db, "delete from year_end_periods where id='2025-01-01'", /cannot be deleted/), true);
    // the engine's order: period first, run later, same transaction
    await db.exec(`begin; update year_end_periods set status='REOPENED' where id='2025-01-01';
      insert into year_end_runs(id,request_key,start_date,end_date,revision,action,equity_code,backup_ref,snapshot,actor,linked_run_id) values('r1','k2','2025-01-01','2025-12-31',1,'REOPEN','9000','b','{}','u','c1'); commit;`);
    const row = await db.query<{ status: string }>("select status from year_end_periods where id='2025-01-01'");
    assert.equal(row.rows[0].status, "REOPENED");
  } finally {
    await db.close();
  }
});

test("L1: a date in a closed year is refused in plain words before any write; an unchanged saved date is left alone", async () => {
  const { db, sql } = await books();
  try {
    await db.exec(`
      insert into customers(id,customer_code,name) values('c1','CC001','C');
      insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status) values('i1','I-1','2025-06-01','c1',100,5,105,105,'ISSUED');
      insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('2025-01-01','2025-01-01','2025-12-31','CLOSED',1,'c');`);
    await assert.rejects(assertYearOpen(sql, "2025-07-01", "an invoice"), /Financial year starting 2025-01-01 is closed\. Reopen it in Year-End before changing an invoice dated 2025-07-01/);
    await assert.rejects(assertYearOpen(sql, "2025-07-01", "an invoice", { table: "invoices", column: "invoice_date", id: "i1" }));
    await assertYearOpen(sql, "2025-06-01", "an invoice", { table: "invoices", column: "invoice_date", id: "i1" });
    await assertYearOpen(sql, "2026-01-05", "an invoice");
  } finally {
    await db.close();
  }
});

test("M7: a staff member other than the administrator cannot write the year-end tables by SQL", async () => {
  const { staffSqlGuard }: any = await import(String("../../desktop/sql-guard.mjs"));
  for (const text of ["update year_end_periods set status='REOPENED'", "delete from year_end_runs", "update year_end_config set enabled=false"]) {
    assert.equal(staffSqlGuard({ role: "ACCOUNTANT", text }).ok, false, text);
    assert.equal(staffSqlGuard({ role: "ADMIN", text }).ok, true, text);
  }
});
