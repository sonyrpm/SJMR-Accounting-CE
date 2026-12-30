import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { ensureTaxEngineTables, FEATURE_TABLES } from "../../../desktop/feature-schema.mjs";
import { BACKUP_TABLES, clearPlan, tableKind } from "../data-class.ts";
import { exportBooksFrom, restoreBooksTables } from "../local-backup.ts";
import { deleteDocumentTax, recordImportedDocumentTax, refreshDocumentTax } from "./document-tax.ts";
import { withTx } from "../app-db.ts";
import { money } from "../money.ts";

// Keep disposable database lifetimes bounded to the test that created them.
const testDatabases = new Set<PGlite>();
function testDatabase() {
  const db = new PGlite();
  testDatabases.add(db);
  return db;
}
afterEach(async () => {
  const databases = [...testDatabases];
  testDatabases.clear();
  const results = await Promise.allSettled(databases.map((db) => db.close()));
  const errors: unknown[] = [];
  for (const result of results) if (result.status === "rejected") errors.push(result.reason);
  if (errors.length) throw new AggregateError(errors, "Test database cleanup failed");
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  } as unknown as Sql;
}

async function books() {
  const db = testDatabase();
  await db.exec(`
    create table invoices (id text primary key, invoice_date date, discount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision, vat_amount double precision default 0);
    create table invoice_items (id text primary key, invoice_id text, amount double precision, tax_rate_value double precision, sort_order integer default 0);
    create table purchases (id text primary key, purchase_date date, discount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision, vat_amount double precision default 0);
    create table purchase_items (id text primary key, purchase_id text, amount double precision, tax_rate_value double precision, sort_order integer default 0);
    create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text);
  `);
  await ensureTaxEngineTables(asSql(db)); // as the migration / startup does; a save never creates it
  return db;
}

async function addInvoice(db: PGlite, id: string, lines: [number, number | null][], opts: { discount?: number; kind?: string; pct?: number | null } = {}) {
  await db.query("insert into invoices (id, invoice_date, discount, vat_kind, vat_rate_pct) values ($1,'2026-03-05',$2,$3,$4)", [id, opts.discount ?? 0, opts.kind ?? "STANDARD", opts.pct ?? 5]);
  for (let i = 0; i < lines.length; i += 1) {
    await db.query("insert into invoice_items (id, invoice_id, amount, tax_rate_value, sort_order) values ($1,$2,$3,$4,$5)", [`${id}-l${i}`, id, lines[i][0], lines[i][1], i]);
  }
}

type Row = { line_id: string | null; direction: string; component: string; rate: number | null; taxable: number; amount: number; kind: string; pack_version: string };
async function rowsFor(db: PGlite, docType: string, id: string) {
  return (await db.query<Row>("select * from document_tax where doc_type = $1 and doc_id = $2 order by line_id nulls first, direction, id", [docType, id])).rows;
}

test("the migration and the feature schema create the same table", async () => {
  const a = testDatabase();
  await a.exec(read("migrations/0063_document_tax.sql"));
  const b = testDatabase();
  await ensureTaxEngineTables(asSql(b));
  const cols = async (db: PGlite) =>
    (await db.query("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_name = 'document_tax' order by column_name")).rows;
  assert.deepEqual(await cols(a), await cols(b));
  assert.ok((await cols(a)).length >= 15);
  await ensureTaxEngineTables(asSql(b)); // safe to run again
});

test("an invoice gets header + line rows that add up to its VAT", async () => {
  const db = await books();
  await addInvoice(db, "i1", [[238.1, 5], [261.9, 5]]);
  await refreshDocumentTax(asSql(db), "invoice", "i1");
  const rows = await rowsFor(db, "invoice", "i1");
  const head = rows.filter((r) => r.line_id == null);
  const lines = rows.filter((r) => r.line_id != null);
  assert.equal(head.length, 1);
  assert.equal(head[0].direction, "OUTPUT");
  assert.equal(head[0].component, "VAT");
  // Fix 481: UAE VAT defaults to Off (per rate on summed lines = 25.00; lines allocated to sum to header)
  assert.equal(head[0].amount, 25);
  assert.equal(head[0].taxable, 500);
  assert.equal(head[0].rate, 5);
  assert.equal(head[0].pack_version, "1");
  assert.deepEqual(lines.map((r) => [r.line_id, r.amount]), [["i1-l0", 11.91], ["i1-l1", 13.09]]);
  assert.equal(money(lines.reduce((s, r) => s + r.amount, 0)), head[0].amount);
});

test("saving again replaces the rows; deleting removes them", async () => {
  const db = await books();
  const sql = asSql(db);
  await addInvoice(db, "i1", [[100, 5]]);
  await refreshDocumentTax(sql, "invoice", "i1");
  await refreshDocumentTax(sql, "invoice", "i1");
  assert.equal((await rowsFor(db, "invoice", "i1")).length, 2);
  await db.query("update invoice_items set amount = 300 where id = 'i1-l0'");
  await refreshDocumentTax(sql, "invoice", "i1");
  const rows = await rowsFor(db, "invoice", "i1");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].amount, 15);
  await deleteDocumentTax(sql, "invoice", "i1");
  assert.equal((await rowsFor(db, "invoice", "i1")).length, 0);
  await refreshDocumentTax(sql, "invoice", "missing");
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from document_tax")).rows[0].n, 0);
});

test("discount, mixed rates and a zero-rated line", async () => {
  const db = await books();
  await addInvoice(db, "i2", [[100, 5], [200, 10], [50, 0]], { discount: 10 });
  await refreshDocumentTax(asSql(db), "invoice", "i2");
  const rows = await rowsFor(db, "invoice", "i2");
  const head = rows.find((r) => r.line_id == null)!;
  assert.equal(head.rate, null, "mixed rates have no single document rate");
  const lines = rows.filter((r) => r.line_id != null);
  assert.equal(lines.length, 3);
  assert.equal(lines.find((r) => r.line_id === "i2-l2")!.amount, 0);
  assert.equal(lines.find((r) => r.line_id === "i2-l2")!.taxable, 48.57, "10 discount shared by amount: 50 - 1.43");
  assert.equal(money(lines.reduce((s, r) => s + r.amount, 0)), head.amount);
});

test("a purchase is INPUT; reverse charge writes both sides, zero for the supplier total", async () => {
  const db = await books();
  await db.query("insert into purchases (id, purchase_date, discount, vat_kind, vat_rate_pct) values ('p1','2026-03-05',0,'STANDARD',5), ('p2','2026-03-05',0,'REVERSE',5)");
  await db.query("insert into purchase_items (id, purchase_id, amount, tax_rate_value, sort_order) values ('p1-l0','p1',100,5,0), ('p2-l0','p2',100,5,0)");
  const sql = asSql(db);
  await refreshDocumentTax(sql, "purchase", "p1");
  await refreshDocumentTax(sql, "purchase", "p2");
  const p1 = await rowsFor(db, "purchase", "p1");
  assert.deepEqual(p1.map((r) => r.direction), ["INPUT", "INPUT"]);
  const p2 = await rowsFor(db, "purchase", "p2");
  assert.equal(p2.filter((r) => r.line_id == null).map((r) => r.direction).sort().join(), "INPUT,OUTPUT");
  assert.equal(p2.filter((r) => r.line_id != null).map((r) => r.direction).sort().join(), "INPUT,OUTPUT");
  assert.ok(p2.every((r) => r.amount === 5 && r.kind === "REVERSE"));
});

test("zero and exempt documents keep a zero row with the taxable base", async () => {
  const db = await books();
  await addInvoice(db, "z1", [[80, 0]], { kind: "ZERO", pct: 0 });
  await addInvoice(db, "e1", [[80, null]], { kind: "EXEMPT", pct: 0 });
  await refreshDocumentTax(asSql(db), "invoice", "z1");
  await refreshDocumentTax(asSql(db), "invoice", "e1");
  for (const [id, kind] of [["z1", "ZERO"], ["e1", "EXEMPT"]]) {
    const rows = await rowsFor(db, "invoice", id);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.amount === 0 && r.taxable === 80 && r.kind === kind), id);
  }
});

test("an old line with no stored rate uses the document rate", async () => {
  const db = await books();
  await addInvoice(db, "o1", [[200, null]], { pct: 5 });
  await refreshDocumentTax(asSql(db), "invoice", "o1");
  assert.equal((await rowsFor(db, "invoice", "o1"))[0].amount, 10);
});

test("a failing tax-row write never breaks the save around it", async () => {
  const db = await books();
  const sql = asSql(db);
  await addInvoice(db, "f1", [[100, 5]]);
  await db.exec("alter table document_tax add constraint no_rows check (amount < 0)");
  await withTx(sql, async () => {
    await refreshDocumentTax(sql, "invoice", "f1");
    await sql.query("update invoices set vat_amount = 5 where id = 'f1'");
  });
  assert.equal((await db.query<{ vat_amount: number }>("select vat_amount from invoices where id = 'f1'")).rows[0].vat_amount, 5, "the document change was committed");
  assert.equal((await rowsFor(db, "invoice", "f1")).length, 0);
});

/** An invoice saved inside an outer transaction, then the tax step, exactly in the order saveInvoice does it. */
async function saveInside(db: PGlite, sql: Sql, after: () => Promise<void>) {
  await withTx(sql, async () => {
    await db.query("insert into invoices (id, invoice_date, discount, vat_kind) values ('new1','2026-03-05',0,'STANDARD')");
    await db.query("insert into invoice_items (id, invoice_id, amount, tax_rate_value, sort_order) values ('new1-l0','new1',100,5,0)");
    await after();
  });
}
const count = async (db: PGlite, table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

test("Fix 67: a tax SQL error before the savepoint can no longer roll the new invoice back", async () => {
  // header read fails: the invoices table has no vat_rate_pct column
  const db = testDatabase();
  await db.exec(`
    create table invoices (id text primary key, invoice_date date, discount double precision default 0, vat_kind text default 'STANDARD');
    create table invoice_items (id text primary key, invoice_id text, amount double precision, tax_rate_value double precision, sort_order integer default 0);
    create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text);
  `);
  await ensureTaxEngineTables(asSql(db));
  const sql = asSql(db);
  await saveInside(db, sql, () => refreshDocumentTax(sql, "invoice", "new1"));
  assert.equal(await count(db, "invoices"), 1, "the invoice must still be saved");
  assert.equal(await count(db, "invoice_items"), 1);
  assert.equal(await count(db, "document_tax"), 0);
  const note = (await db.query<{ source: string; message: string }>("select source, message from developer_errors")).rows;
  assert.equal(note.length, 1, "the skipped tax rows are recorded for the Developer");
  assert.equal(note[0].source, "tax-rows");
});

test("Fix 67: an item-read failure and a delete failure keep the save too", async () => {
  // item read fails: no tax_rate_value column
  let db = testDatabase();
  await db.exec(`
    create table invoices (id text primary key, invoice_date date, discount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision);
    create table invoice_items (id text primary key, invoice_id text, amount double precision, sort_order integer default 0);
  `);
  await ensureTaxEngineTables(asSql(db));
  let sql = asSql(db);
  await db.exec("insert into invoice_items (id, invoice_id, amount) values ('x','none',1)").catch(() => undefined);
  await withTx(sql, async () => {
    await db.query("insert into invoices (id, invoice_date, vat_rate_pct) values ('n2','2026-03-05',5)");
    await refreshDocumentTax(sql, "invoice", "n2");
  });
  assert.equal(await count(db, "invoices"), 1);
  // delete fails: the tax table has been changed under us
  db = await books();
  sql = asSql(db);
  await db.exec("alter table document_tax rename column doc_id to doc_id_old");
  await withTx(sql, async () => {
    await db.query("insert into invoices (id, invoice_date) values ('n3','2026-03-05')");
    await deleteDocumentTax(sql, "invoice", "n3");
  });
  assert.equal(await count(db, "invoices"), 1);
});

test("Fix 67: the first save after an upgrade does not create the table inside the save", async () => {
  const db = testDatabase();
  await db.exec(`
    create table invoices (id text primary key, invoice_date date, discount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision);
    create table invoice_items (id text primary key, invoice_id text, amount double precision, tax_rate_value double precision, sort_order integer default 0);
  `);
  const sql = asSql(db);
  await saveInside(db, sql, () => refreshDocumentTax(sql, "invoice", "new1"));
  assert.equal(await count(db, "invoices"), 1);
  assert.equal((await db.query<{ t: string | null }>("select to_regclass('public.document_tax')::text as t")).rows[0].t, null, "no DDL during a save");
  await deleteDocumentTax(sql, "invoice", "new1");
});

test("Fix 67: if the savepoint cannot be rolled back the save fails visibly, not with a false success", async () => {
  const db = await books();
  await db.exec("alter table invoices drop column vat_rate_pct"); // makes the tax read fail
  const real = asSql(db);
  const sql = {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      if (/^rollback to savepoint/i.test(text.trim())) throw new Error("savepoint rollback failed");
      return real.query<T>(text, params);
    },
  } as unknown as Sql;
  await assert.rejects(
    () => withTx(sql, async () => {
      await db.query("insert into invoices (id, invoice_date) values ('new9','2026-03-05')");
      await db.query("insert into invoice_items (id, invoice_id, amount, tax_rate_value, sort_order) values ('new9-l0','new9',100,5,0)");
      await refreshDocumentTax(sql, "invoice", "new9");
    }),
    /The save was stopped/,
  );
  assert.equal(await count(db, "invoices"), 0, "nothing was half-saved");
});

test("Fix 67: used on its own (no surrounding save) a tax failure does not throw", async () => {
  const db = await books();
  await db.exec("alter table invoice_items drop column tax_rate_value");
  await addInvoiceNoItems(db);
  await refreshDocumentTax(asSql(db), "invoice", "solo");
  assert.equal(await count(db, "document_tax"), 0);
  assert.equal(await count(db, "invoices"), 1);
});
async function addInvoiceNoItems(db: PGlite) {
  await db.query("insert into invoices (id, invoice_date, discount, vat_kind, vat_rate_pct) values ('solo','2026-03-05',0,'STANDARD',5)");
}

async function importedBooks() {
  const db = testDatabase();
  await db.exec(`
    create table invoices (id text primary key, subtotal double precision default 0, discount double precision default 0, vat_amount double precision default 0, vat_kind text default 'STANDARD');
    create table invoice_items (id text primary key, invoice_id text, amount double precision, vat_amount double precision default 0, sort_order integer default 0);
    create table purchases (id text primary key, subtotal double precision default 0, discount double precision default 0, vat_amount double precision default 0, vat_kind text default 'STANDARD');
    create table purchase_items (id text primary key, purchase_id text, amount double precision, vat_amount double precision default 0, sort_order integer default 0);
    create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text);
  `);
  await ensureTaxEngineTables(asSql(db));
  return db;
}

test("S4: an imported document gets rows copied from its stored VAT, never recomputed", async () => {
  const db = await importedBooks();
  const sql = asSql(db);
  // the shape found in the real books check: VAT = inclusive total - subtotal, 0.01 off 5% of the subtotal
  await db.exec(`insert into invoices (id, subtotal, vat_amount) values ('imp1', 798.09, 39.91)`);
  await db.exec(`insert into invoice_items (id, invoice_id, amount, vat_amount, sort_order) values ('a','imp1',360,18,0), ('b','imp1',200,10,1), ('c','imp1',238.09,11.91,2)`);
  await recordImportedDocumentTax(sql, "invoice", "imp1");
  const rows = (await db.query<{ line_id: string | null; direction: string; rate: number | null; taxable: number; amount: number; rule_id: string; kind: string }>(
    "select line_id, direction, rate, taxable, amount, rule_id, kind from document_tax where doc_id = 'imp1' order by line_id nulls first",
  )).rows;
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { line_id: null, direction: "OUTPUT", rate: 5, taxable: 798.09, amount: 39.91, rule_id: "import", kind: "STANDARD" });
  assert.equal(rows.find((r) => r.line_id === "c")!.amount, 11.91, "the imported line VAT stays as imported");
  await recordImportedDocumentTax(sql, "invoice", "imp1");
  assert.equal(await count(db, "document_tax"), 4, "running again replaces, never doubles");
});

test("S4: an imported purchase is INPUT; a missing document or a tax failure never stops the import", async () => {
  const db = await importedBooks();
  const sql = asSql(db);
  await db.exec(`insert into purchases (id, subtotal, vat_amount) values ('pp', 100, 5)`);
  await db.exec(`insert into purchase_items (id, purchase_id, amount, vat_amount, sort_order) values ('x','pp',100,5,0)`);
  await recordImportedDocumentTax(sql, "purchase", "pp");
  assert.deepEqual((await db.query<{ d: string }>("select distinct direction as d from document_tax")).rows.map((r) => r.d), ["INPUT"]);
  await recordImportedDocumentTax(sql, "purchase", "nope");
  // a failure inside the import transaction keeps the imported document
  await db.exec("alter table document_tax rename column doc_id to doc_id_old");
  await withTx(sql, async () => {
    await db.query("insert into purchases (id, subtotal, vat_amount) values ('keep', 10, 0.5)");
    await recordImportedDocumentTax(sql, "purchase", "keep");
  });
  assert.equal(await count(db, "purchases"), 2);
});

test("backup plan: document_tax is a transaction table, cleared, backed up and restored", async () => {
  assert.ok((FEATURE_TABLES as readonly string[]).includes("document_tax"));
  assert.equal(tableKind("document_tax"), "transaction");
  assert.ok(BACKUP_TABLES.includes("document_tax"));
  assert.ok(clearPlan(["document_tax", "invoices"]).deleteOrder.includes("document_tax"));
  assert.match(read("desktop/books-server.mjs"), /"document_tax"/);

  const mk = async () => {
    const db = testDatabase();
    for (const name of BACKUP_TABLES) {
      if ((FEATURE_TABLES as readonly string[]).includes(name)) continue;
      if (name === "settings") await db.exec(`create table settings (id text primary key, module_flags text not null default '{}')`);
      else if (name === "customers" || name === "suppliers") await db.exec(`create table ${name} (id text primary key, balance double precision not null default 0)`);
      else if (name === "voucher_lines") await db.exec(`create table voucher_lines (id text primary key, voucher_id text, debit double precision not null default 0, credit double precision not null default 0)`);
      else await db.exec(`create table ${name} (id text primary key)`);
    }
    await db.exec(`insert into settings (id) values ('company')`);
    return db;
  };
  const a = await mk();
  await ensureTaxEngineTables(asSql(a));
  await a.exec(`insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, pack_version) values ('t1','invoice','i1',null,'VAT','OUTPUT',5,500,25,'STANDARD','1'), ('t2','invoice','i1','l1','VAT','OUTPUT',5,238.1,11.91,'STANDARD','1')`);
  const file = await exportBooksFrom(asSql(a));
  assert.equal(file.tables.document_tax.length, 2);

  const b = await mk();
  await ensureTaxEngineTables(asSql(b));
  await restoreBooksTables(asSql(b), file);
  const back = (await b.query<{ amount: number }>("select amount from document_tax order by id")).rows;
  assert.deepEqual(back.map((r) => r.amount), [25, 11.91]);

  // an older backup file that has no document_tax key restores without error and leaves the table empty
  const older = { ...file, tables: { ...file.tables } };
  delete (older.tables as Record<string, unknown>).document_tax;
  const c = await mk();
  await ensureTaxEngineTables(asSql(c));
  await assert.rejects(() => restoreBooksTables(asSql(c), older), /document_tax.*missing|incomplete/i);
  delete older.table_manifest; // Genuine older backups predate the completeness manifest.
  await restoreBooksTables(asSql(c), older);
  assert.equal((await c.query<{ n: number }>("select count(*)::int as n from document_tax")).rows[0].n, 0);
});

test("invoice and purchase saves and deletes keep the tax rows in step", () => {
  const sales = read("src/lib/server/sales.ts");
  const purchases = read("src/lib/server/purchases.ts");
  const between = (src: string, a: string, b: string) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  assert.match(between(sales, "export const saveInvoice", "export const deleteInvoice"), /refreshDocumentTax\(sql, "invoice", id\)/);
  assert.match(between(sales, "export const deleteInvoice", "export const deleteProforma"), /deleteDocumentTax\(sql, "invoice", data\.id\)/);
  assert.match(between(sales, "export const convertProforma", "export const listReceipts"), /refreshDocumentTax\(sql, "invoice", id\)/);
  assert.match(between(purchases, "export const savePurchase", "export const deletePurchase"), /refreshDocumentTax\(sql, "purchase", id\)/);
  assert.match(between(purchases, "export const deletePurchase", "async function paymentBillLabels"), /withTx\(sql, async \(\) => \{ await removePurchase\(sql, staff, data\.id\); \}\)/);
  assert.match(between(purchases, "async function removePurchase", "export const deletePurchase"), /deleteDocumentTax\(sql, "purchase", data\.id\)/);
  // posting and totals are untouched: the helper is called after the journal and never changes a document
  assert.doesNotMatch(read("src/lib/tax/document-tax.ts"), /update (invoices|purchases)|insert into (vouchers|voucher_lines)/);
  // Fix 67: no table is created during a save, and startup repair no longer hides a tax-schema failure
  assert.doesNotMatch(read("src/lib/tax/document-tax.ts"), /create table|ensureTaxEngineTables|WeakSet/i);
  assert.doesNotMatch(read("src/lib/books-repair.ts"), /ensureTaxEngineTables/);
});
