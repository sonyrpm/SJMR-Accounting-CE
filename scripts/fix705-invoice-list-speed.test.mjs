// Fix 705: the Invoices list reads its default order from an index and looks up locks only for the invoices it shows.
// Same rows, same order and same lock flags as before, checked on a real PGlite database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const sales = readFileSync("src/lib/server/sales.ts", "utf8");
const list = sales.slice(sales.indexOf("export const listInvoices"), sales.indexOf("export const getInvoice"));
const ORDER = "i.invoice_date desc nulls last, i.created_at desc nulls last, i.id asc";

test("indexes are made once, failures are harmless, and the default order is unchanged", () => {
  assert.match(sales, /Fix 705/);
  assert.match(sales, /create index if not exists invoices_list_order_idx on invoices \(invoice_date desc nulls last, created_at desc nulls last, id\)/);
  assert.match(sales, /create index if not exists credit_notes_invoice_idx on credit_notes \(invoice_id\)/);
  assert.match(sales, /await sql\.query\(ddl\)\.catch\(\(\) => undefined\);/);
  assert.match(list, /await onceSchema\(sql, "invoice-list-indexes", \(\) => ensureInvoiceListIndexes\(sql\)\);/);
  assert.ok(list.includes(`"${ORDER}"`));
});

test("the lock lookup covers only the shown invoices", () => {
  assert.match(list, /const shownIds = rows\.map\(\(row\) => asStr\(row\.id\)\);/);
  assert.match(list, /select invoice_id from receipts where invoice_id = any\(\$1::text\[\]\)/);
  assert.match(list, /select invoice_id from credit_notes where invoice_id = any\(\$1::text\[\]\)/);
  assert.doesNotMatch(list, /where invoice_id is not null/);
});

test("same rows, order and lock flags with the index and the scoped lookup", async () => {
  const db = new PGlite();
  await db.exec(`create table invoices (id text primary key, invoice_date date, created_at timestamptz);
    create table receipts (id text primary key, invoice_id text);
    create table credit_notes (id text primary key, invoice_id text);
    insert into invoices select 'i'||g, case when g%17=0 then null else date '2026-01-01' + (g%40) end, case when g%13=0 then null else timestamp '2026-01-01' + (g%7||' hours')::interval end from generate_series(1,600) g;
    insert into receipts select 'r'||g, case when g%9=0 then null else 'i'||(g*7%650) end from generate_series(1,300) g;
    insert into credit_notes select 'c'||g, 'i'||(g*11%650) from generate_series(1,40) g;`);
  const page = async () => (await db.query("select i.id from invoices i order by " + `${ORDER}` + " limit 200")).rows.map((r) => r.id);
  const oldLocks = async (ids) => { const all = new Set((await db.query("select invoice_id from receipts where invoice_id is not null union select invoice_id from credit_notes where invoice_id is not null")).rows.map((r) => r.invoice_id)); return ids.map((id) => all.has(id)); };
  const newLocks = async (ids) => { const some = new Set((await db.query("select invoice_id from receipts where invoice_id = any($1::text[]) union select invoice_id from credit_notes where invoice_id = any($1::text[])", [ids])).rows.map((r) => r.invoice_id)); return ids.map((id) => some.has(id)); };
  const before = await page();
  const lockBefore = await oldLocks(before);
  await db.exec("create index invoices_list_order_idx on invoices (invoice_date desc nulls last, created_at desc nulls last, id); create index credit_notes_invoice_idx on credit_notes (invoice_id); create index receipts_invoice_idx on receipts (invoice_id); analyze");
  const after = await page();
  assert.deepEqual(after, before);
  assert.deepEqual(await newLocks(after), lockBefore);
  assert.ok(lockBefore.some(Boolean) && lockBefore.some((x) => !x));
  await db.close();
});
