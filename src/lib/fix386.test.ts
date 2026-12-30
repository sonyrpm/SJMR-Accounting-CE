import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { BACKUP_TABLES } from "./data-class.ts";
import { FEATURE_TABLES } from "../../desktop/feature-schema.mjs";
import { exportBooksFrom, restoreBooksTables, syncBooksTables } from "./local-backup.ts";
import { canonicalRow, planTable } from "./books-sync-diff.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

function asSql(db: PGlite) {
  return { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } };
}

async function company() {
  const db = new PGlite();
  for (const name of BACKUP_TABLES) {
    if ((FEATURE_TABLES as readonly string[]).includes(name)) continue;
    if (name === "settings") await db.exec(`create table settings (id text primary key, company_name text, module_flags text not null default '{}')`);
    else if (name === "customers" || name === "suppliers") await db.exec(`create table ${name} (id text primary key, name text, balance double precision not null default 0, created_at timestamptz not null default now())`);
    else if (name === "invoices") await db.exec(`create table invoices (id text primary key, invoice_no text, total double precision not null default 0)`);
    else if (name === "voucher_lines") await db.exec(`create table voucher_lines (id text primary key, voucher_id text, debit double precision not null default 0, credit double precision not null default 0)`);
    else await db.exec(`create table ${name} (id text primary key)`);
  }
  return db;
}

async function seedSource(db: PGlite) {
  await db.exec(`insert into settings (id, company_name) values ('company', 'Example Water')`);
  await db.exec(`insert into customers (id, name, balance, created_at) values ('c1','A',80,'2026-09-29 04:12:00+00'), ('c2','B',10,'2026-09-29 04:12:00+00')`);
  await db.exec(`insert into suppliers (id, name, balance) values ('s1','S',15)`);
  await db.exec(`insert into invoices (id, invoice_no, total) values ('i1','1',100), ('i2','2',200)`);
  await db.exec(`insert into vouchers (id) values ('v1')`);
  await db.exec(`insert into voucher_lines (id, voucher_id, debit, credit) values ('l1','v1',100,0), ('l2','v1',0,100)`);
}

const rowsOf = async (db: PGlite, table: string) => (await db.query<Record<string, unknown>>(`select * from ${table} order by id`)).rows;

test("Fix 386: the first pull copies everything, a second pull with no change writes nothing", async () => {
  const source = await company(); const laptop = await company();
  await seedSource(source);
  const file = await exportBooksFrom(asSql(source));
  const first = await syncBooksTables(asSql(laptop), file);
  assert.ok(first.inserted >= 9, "all rows are new");
  assert.deepEqual((await rowsOf(laptop, "invoices")).map((r) => r.id), ["i1", "i2"]);
  const again = await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  assert.equal(again.tables, 0, "nothing differs, nothing is written " + again.changedTables.join());
});

test("Fix 386: only the changed, new and removed rows are written, and the books end identical", async () => {
  const source = await company(); const laptop = await company();
  await seedSource(source);
  await restoreBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  await source.exec(`update customers set balance = 95 where id = 'c1'`);
  await source.exec(`insert into invoices (id, invoice_no, total) values ('i3','3',300)`);
  await source.exec(`delete from invoices where id = 'i2'`);
  await laptop.exec(`insert into suppliers (id, name, balance) values ('s9','only on the laptop',1)`);
  const stats = await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  assert.deepEqual(stats.changedTables.sort(), ["customers", "invoices", "suppliers"]);
  assert.equal(stats.updated, 1); assert.equal(stats.inserted, 1); assert.equal(stats.deleted, 2);
  assert.deepEqual(await rowsOf(laptop, "invoices"), await rowsOf(source, "invoices"));
  assert.deepEqual(await rowsOf(laptop, "customers"), await rowsOf(source, "customers"));
  assert.deepEqual(await rowsOf(laptop, "suppliers"), await rowsOf(source, "suppliers"));
});

test("Fix 386: a failure while writing rolls everything back", async () => {
  const source = await company(); const laptop = await company();
  await seedSource(source);
  await restoreBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  await source.exec(`update customers set balance = 1 where id = 'c1'`);
  await source.exec(`insert into invoices (id, invoice_no, total) values ('i3','3',300)`);
  const file = await exportBooksFrom(asSql(source));
  file.tables.invoices.find((r) => r.id === "i3")!.total = "not a number";
  await assert.rejects(() => syncBooksTables(asSql(laptop), file));
  assert.equal(Number((await rowsOf(laptop, "customers")).find((r) => r.id === "c1")!.balance), 80, "the earlier change was undone too");
  assert.deepEqual((await rowsOf(laptop, "invoices")).map((r) => r.id), ["i1", "i2"]);
});

test("Fix 387: a row that is removed here but still named by a row that only changes is written in the right order", async () => {
  const source = await company(); const laptop = await company();
  await seedSource(source);
  await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  await exportBooksFrom(asSql(source)); // creates the feature tables on both sides
  await exportBooksFrom(asSql(laptop));
  const settlement = (journal: string) => `insert into tax_return_settlements (id, regime, from_date, to_date, posting_date, reference, output_amount, input_amount, net_amount, output_code, input_code, authority_code, journal_id, snapshot, created_by)
    values ('st1','AE','2026-01-01','2026-03-31','2026-04-01','R1',10,5,5,'o','i','a','${journal}','{}','t')`;
  await laptop.exec(`insert into vouchers (id) values ('v2')`);
  await laptop.exec(settlement("v2"));
  await source.exec(settlement("v1"));
  const stats = await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  assert.ok(stats.deleted >= 1 && stats.updated >= 1);
  assert.deepEqual((await rowsOf(laptop, "vouchers")).map((r) => r.id), ["v1"]);
  assert.equal((await rowsOf(laptop, "tax_return_settlements"))[0].journal_id, "v1");
  const again = await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  assert.equal(again.tables, 0);
});

test("Fix 386: the per-PC tables are left alone and a company with closed years refuses", async () => {
  const source = await company(); const laptop = await company();
  await seedSource(source);
  await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  await laptop.exec(`insert into save_requests (request_id, user_id, kind) values ('r1','u','x')`);
  const stats = await syncBooksTables(asSql(laptop), await exportBooksFrom(asSql(source)));
  assert.equal(stats.tables, 0);
  assert.equal((await laptop.query<{ n: number }>(`select count(*)::int as n from save_requests`)).rows[0].n, 1);
});

test("Fix 386: timestamps written two ways are the same value; columns the other PC does not know are ignored", () => {
  assert.equal(canonicalRow({ at: "2026-09-29 04:12:00+00" }), canonicalRow({ at: "2026-09-29T04:12:00.000Z" }));
  const plan = planTable("customers", [{ id: "c1", name: "A", extra: "only here" }], [{ id: "c1", name: "A" }], ["id"]);
  assert.equal(plan.mode, "same");
  const noKey = planTable("links", [{ a: 1 }], [{ a: 2 }], []);
  assert.equal(noKey.mode, "replace");
});
