import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { MASTER_TABLES, TRANSACTION_DELETE_ORDER, clearPlan } from "../src/lib/data-class.ts";

async function buildCompany() {
  const db = new PGlite();
  for (const name of [...MASTER_TABLES, ...TRANSACTION_DELETE_ORDER]) {
    const extra = name === "customers" || name === "suppliers" ? ", balance double precision not null default 0" : name === "items" ? ", stock_qty double precision not null default 0, unit_price double precision not null default 0" : "";
    await db.exec(`create table ${name} (id text primary key${extra})`);
  }
  await db.exec(`create table future_module_rows (id text primary key)`);
  await db.exec(`insert into customers (id, balance) values ('c1', 80), ('c2', 20)`);
  await db.exec(`insert into suppliers (id, balance) values ('s1', 15)`);
  await db.exec(`insert into items (id, stock_qty, unit_price) values ('i1', 7, 12.5)`);
  await db.exec(`insert into accounts (id) values ('a1')`);
  await db.exec(`insert into jobs (id) values ('j1')`);
  await db.exec(`insert into job_hours (id) values ('h1'), ('h2')`);
  await db.exec(`insert into invoices (id) values ('inv1'), ('inv2')`);
  await db.exec(`insert into receipts (id) values ('r1')`);
  await db.exec(`insert into whatsapp_messages (id) values ('w1')`);
  await db.exec(`insert into pos_sale_requests (id) values ('p1')`);
  await db.exec(`insert into future_module_rows (id) values ('x1')`);
  return db;
}

async function counts(db) {
  const out = {};
  for (const name of ["customers", "suppliers", "items", "accounts", "jobs", "job_hours", "invoices", "receipts", "whatsapp_messages", "pos_sale_requests"]) {
    const rows = await db.query(`select count(*)::int as n from ${name}`);
    out[name] = rows.rows[0].n;
  }
  const bal = await db.query(`select coalesce(sum(balance),0) as n from customers`);
  const stock = await db.query(`select coalesce(sum(stock_qty),0) as q, coalesce(sum(unit_price),0) as price from items`);
  out.customerBalance = Number(bal.rows[0].n);
  out.stockQty = Number(stock.rows[0].q);
  out.itemPrice = Number(stock.rows[0].price);
  return out;
}

test("clear stops on an unclassified table and leaves both companies", async () => {
  const a = await buildCompany();
  const b = await buildCompany();
  const beforeA = await counts(a);
  const beforeB = await counts(b);
  const tables = (await a.query(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name);
  const plan = clearPlan(tables);
  assert.deepEqual(plan.unknown, ["future_module_rows"]);
  assert.deepEqual(await counts(a), beforeA);
  assert.deepEqual(await counts(b), beforeB);
  await a.close();
  await b.close();
});

test("classified clear keeps masters, zeros balances, and does not touch the other company", async () => {
  const a = await buildCompany();
  const b = await buildCompany();
  await a.exec("drop table future_module_rows");
  const beforeB = await counts(b);
  const tables = (await a.query(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name);
  const plan = clearPlan(tables);
  assert.deepEqual(plan.unknown, []);
  await a.exec("begin");
  for (const table of plan.deleteOrder) await a.exec(`delete from ${table}`);
  await a.exec("update customers set balance = 0");
  await a.exec("update suppliers set balance = 0");
  await a.exec("update items set stock_qty = 0");
  await a.exec("commit");
  const afterA = await counts(a);
  assert.equal(afterA.customers, 2);
  assert.equal(afterA.suppliers, 1);
  assert.equal(afterA.items, 1);
  assert.equal(afterA.accounts, 1);
  assert.equal(afterA.customerBalance, 0);
  assert.equal(afterA.stockQty, 0);
  assert.equal(afterA.itemPrice, 12.5);
  assert.equal(afterA.jobs, 0);
  assert.equal(afterA.job_hours, 0);
  assert.equal(afterA.invoices, 0);
  assert.equal(afterA.receipts, 0);
  assert.equal(afterA.whatsapp_messages, 0);
  assert.equal(afterA.pos_sale_requests, 0);
  const afterB = await counts(b);
  assert.equal(afterB.jobs, beforeB.jobs);
  assert.equal(afterB.invoices, 2);
  assert.equal(afterB.customerBalance, 100);
  const other = await b.query(`select count(*)::int as n from future_module_rows`);
  assert.equal(other.rows[0].n, 1);
  await a.close();
  await b.close();
});
