// Fix 704: the unit-label fill that runs when the books open reads only lines with no unit label, through a small partial index.
// Same update and same result as before, checked on a real PGlite database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const seed = readFileSync("src/lib/item-catalog-seed.ts", "utf8");
const loop = seed.slice(seed.lastIndexOf("for (const table of DOC_UNIT_TABLES)"));
const UPDATE = "update invoice_items as line set unit_label = it.unit from items it where line.item_id = it.id and coalesce(line.unit_label, '') = '' and coalesce(it.unit, '') <> ''";

test("the partial index is made just before the unchanged update, and a failure to make it is harmless", () => {
  assert.match(loop, /Fix 704/);
  assert.match(loop, /create index if not exists \$\{table\}_unit_blank_idx on \$\{table\} \(item_id\) where coalesce\(unit_label, ''\) = ''/);
  assert.match(loop, /\.catch\(\(\) => undefined\);/);
  assert.ok(loop.indexOf("_unit_blank_idx") < loop.indexOf("as line set unit_label = it.unit"));
  assert.match(loop, /where line\.item_id = it\.id and coalesce\(line\.unit_label, ''\) = '' and coalesce\(it\.unit, ''\) <> ''/);
});

test("with the index the update fills exactly the same lines", async () => {
  const run = async (withIndex) => {
    const db = new PGlite();
    await db.exec(`create table items (id text primary key, unit text);
      create table invoice_items (id text primary key, item_id text, unit_label text);
      insert into items values ('a','NOS'),('b',''),('c',null),('d','KG');
      insert into invoice_items values ('1','a',null),('2','a',''),('3','a','BOX'),('4','b',null),('5','c',''),('6','d',null),('7',null,null),('8','x',null);`);
    if (withIndex) await db.exec("create index if not exists invoice_items_unit_blank_idx on invoice_items (item_id) where coalesce(unit_label, '') = ''");
    await db.exec(UPDATE);
    await db.exec("insert into invoice_items values ('9','d','')");
    await db.exec(UPDATE);
    const rows = (await db.query("select id, unit_label from invoice_items order by id")).rows;
    await db.close();
    return rows;
  };
  const before = await run(false);
  assert.deepEqual(await run(true), before);
  assert.deepEqual(before.map((r) => r.unit_label), ["NOS", "NOS", "BOX", null, "", "KG", null, null, "KG"]);
});
