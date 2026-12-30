// Fix 711: indexes on the parent link of quotation, proforma, purchase order, delivery note and bill lines, and on a bill's
// supplier. Made when the books are prepared; a missing table or a failure is skipped. Same rows, checked on a real PGlite database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const src = readFileSync("src/lib/doc-parent-indexes.ts", "utf8");
const seed = readFileSync("src/lib/item-catalog-seed.ts", "utf8");
const DDL = [...src.matchAll(/"(create index if not exists [^"]+)"/g)].map((m) => m[1]);

test("six parent indexes, made with the item catalog schema, failures skipped", () => {
  assert.match(src, /Fix 711/);
  assert.equal(DDL.length, 6);
  for (const want of ["quotation_items (quotation_id)", "proforma_items (proforma_id)", "purchase_order_items (po_id)", "delivery_note_items (delivery_note_id)", "purchase_items (purchase_id)", "purchases (supplier_id)"]) {
    assert.ok(DDL.some((ddl) => ddl.endsWith(want)), want);
  }
  assert.match(src, /await sql\.query\(ddl\)\.catch\(\(\) => undefined\);/);
  assert.match(seed, /await ensureDocParentIndexes\(sql\); \/\/ Fix 711/);
});

test("on books without some of these tables the others are still made; lookups return the same rows", async () => {
  const db = new PGlite();
  await db.exec(`create table purchases (id text primary key, supplier_id text);
    create table purchase_items (id text primary key, purchase_id text, n int);
    insert into purchases select 'p'||g, 's'||(g%7) from generate_series(1,300) g;
    insert into purchase_items select 'i'||g, 'p'||(g%300), g from generate_series(1,1200) g;`);
  const read = async () => [
    (await db.query("select id from purchase_items where purchase_id = $1 order by id", ["p42"])).rows,
    (await db.query("select id from purchases where supplier_id = $1 order by id", ["s3"])).rows,
  ];
  const before = await read();
  for (const ddl of DDL) await db.query(ddl).catch(() => undefined);
  const made = (await db.query("select indexname from pg_indexes where indexname like '%_idx' order by 1")).rows.map((r) => r.indexname);
  assert.deepEqual(made, ["purchase_items_purchase_idx", "purchases_supplier_idx"]);
  await db.exec("set enable_seqscan = off");
  assert.deepEqual(await read(), before);
  await db.close();
});
