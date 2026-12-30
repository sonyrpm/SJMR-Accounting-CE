import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { prepareYear } from "./year-end-engine.ts";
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
  await sql.query("insert into settings(id,company_name) values('company','Fix 130 test') on conflict(id) do nothing");
  await sql.query("insert into accounts(id,code,name,type) values('9000','9000','9000','EQUITY') on conflict(code) do nothing");
  await sql.query("update year_end_config set enabled=true,confirmed=true,first_date='2023-01-01',equity_code='9000' where id='company'");
  return { db, sql };
}

async function blocked(db: PGlite, query: string) {
  try {
    await db.query(query);
    return false;
  } catch (err) {
    assert.match(String((err as Error).message), /is closed/);
    return true;
  }
}

test("B1: credit / debit notes and excess credit may settle an old-year document; its amounts, date and status stay locked", async () => {
  const { db } = await books();
  try {
    await db.exec(`
      insert into customers(id,customer_code,name) values('c1','CC001','C');
      insert into suppliers(id,supplier_code,name) values('s1','VS001','S');
      insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status) values('i1','I-1','2025-06-01','c1',100,5,105,105,'ISSUED');
      insert into purchases(id,purchase_no,purchase_date,supplier_id,subtotal,vat_amount,total_amount,balance,status) values('p1','P-1','2025-06-01','s1',100,5,105,105,'ISSUED');
      insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('2025-01-01','2025-01-01','2025-12-31','CLOSED',1,'c');`);
    // collections and payments (already allowed)
    assert.equal(await blocked(db, "update invoices set paid_amount=10,balance=95,status='PARTIALLY_PAID' where id='i1'"), false);
    // a credit note / debit note / excess credit dated in an open year settles the old document
    assert.equal(await blocked(db, "update invoices set credit_amount=20,balance=75,status='PARTIALLY_PAID' where id='i1'"), false);
    assert.equal(await blocked(db, "update invoices set excess_credit=5 where id='i1'"), false);
    assert.equal(await blocked(db, "update purchases set debit_amount=30,balance=75,status='PARTIALLY_PAID' where id='p1'"), false);
    // but the document itself cannot be changed
    assert.equal(await blocked(db, "update invoices set total_amount=999 where id='i1'"), true);
    assert.equal(await blocked(db, "update invoices set invoice_date='2026-01-05' where id='i1'"), true);
    assert.equal(await blocked(db, "update invoices set status='CANCELLED' where id='i1'"), true);
    assert.equal(await blocked(db, "update purchases set vat_amount=1 where id='p1'"), true);
    assert.equal(await blocked(db, "delete from invoices where id='i1'"), true);
  } finally {
    await db.close();
  }
});

test("B3: the change counter moves once per transaction, per statement outside one, and a rolled back savepoint does not count", async () => {
  const { db, sql } = await books();
  try {
    await db.exec("insert into customers(id,customer_code,name) values('c1','CC001','C'); insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status) values('i1','I-1','2026-02-01','c1',1,0,1,1,'ISSUED')");
    const rev = async () => Number((await sql.query<{ r: string }>("select revision::text as r from year_end_guard where id='company'"))[0].r);
    const item = (id: string) => `insert into invoice_items(id,invoice_id,description,quantity,unit_price,amount) values('${id}','i1','x',1,1,1)`;
    const a = await rev();
    await db.exec(`begin; ${item("a")}; ${item("b")}; ${item("c")}; commit;`);
    const b = await rev();
    assert.equal(b - a, 1, "three rows in one transaction count once");
    await db.exec(item("d"));
    await db.exec(item("e"));
    assert.equal((await rev()) - b, 2, "each statement outside a transaction counts");
    const c = await rev();
    await db.exec(`begin; savepoint s; ${item("f")}; rollback to s; ${item("g")}; commit;`);
    assert.equal((await rev()) - c, 1, "a rolled back savepoint leaves one count for the committed row");
    const d = await rev();
    await db.exec(`begin; savepoint s; ${item("h")}; rollback to s; rollback;`);
    assert.equal((await rev()) - d, 0, "a rolled back transaction leaves no count");
  } finally {
    await db.close();
  }
});

test("B4: the year-end date check uses this computer's day, not the UTC day", async () => {
  const source = readFileSync(new URL("./year-end-engine.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /new Date\(\)\.toISOString\(\)\.slice\(0, ?10\)/);
  assert.match(source, /localTodayISO\(\)/);
  const { db, sql } = await books();
  const oldTz = process.env.TZ;
  const mockDate = (await import("node:test")).mock;
  try {
    process.env.TZ = "Asia/Dubai";
    // 21:00 UTC on 30 Dec is 01:00 on 31 Dec in Dubai: the last day of 2026 has started there (the UTC day is still 30 Dec).
    mockDate.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T21:00:00Z") });
    const prepared = await prepareYear(sql, "2026-01-01");
    assert.ok(!prepared.errors.includes("This financial year has not ended."), prepared.errors.join(" | "));
    mockDate.timers.reset();
    mockDate.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T19:00:00Z") });
    const early = await prepareYear(sql, "2026-01-01");
    assert.ok(early.errors.includes("This financial year has not ended."));
  } finally {
    mockDate.timers.reset();
    if (oldTz === undefined) delete process.env.TZ;
    else process.env.TZ = oldTz;
    await db.close();
  }
});
