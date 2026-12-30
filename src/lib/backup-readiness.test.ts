import { encodeBooksBackup, decryptBooksJson, backupIsEncrypted } from "../../desktop/backup-codec.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { FEATURE_TABLES, ensureFeatureTables } from "../../desktop/feature-schema.mjs";
import { BACKUP_TABLES } from "./data-class.ts";
import { LEGACY_INDEX_RENAMES, LEGACY_TABLE_RENAMES, renameLegacyBackupTables } from "../../desktop/legacy-names.mjs";
import { BACKUP_CHUNK_ROWS, exportBooksFrom, jsonColumnValue, restoreBooksTables } from "./local-backup.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function asSql(db: PGlite) {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

async function companyWithoutFeatureTables() {
  const db = new PGlite();
  for (const name of BACKUP_TABLES) {
    if ((FEATURE_TABLES as readonly string[]).includes(name)) continue;
    if (name === "settings") {
      await db.exec(`create table settings (id text primary key, module_flags text not null default '{}')`);
    } else if (name === "customers" || name === "suppliers") {
      await db.exec(`create table ${name} (id text primary key, balance double precision not null default 0)`);
    } else if (name === "voucher_lines") {
      await db.exec(
        `create table voucher_lines (
          id text primary key,
          voucher_id text,
          debit double precision not null default 0,
          credit double precision not null default 0
        )`,
      );
    } else {
      await db.exec(`create table ${name} (id text primary key)`);
    }
  }
  await db.exec(`insert into settings (id, module_flags) values ('company', '{"tally":false,"cwv":false}')`);
  await db.exec(`insert into customers (id, balance) values ('c1', 80)`);
  await db.exec(`insert into suppliers (id, balance) values ('s1', 15)`);
  await db.exec(`insert into invoices (id) values ('inv1'), ('inv2')`);
  await db.exec(`insert into vouchers (id) values ('v1')`);
  await db.exec(
    `insert into voucher_lines (id, voucher_id, debit, credit) values ('l1','v1',150,0), ('l2','v1',0,150)`,
  );
  return db;
}

function moneySum(rows: Record<string, unknown>[], key: string) {
  return rows.reduce((total, row) => total + Number(row[key] || 0), 0);
}

test("desktop restore includes the feature tables and prepares them on the books queue", () => {
  const desktop = readFileSync(join(ROOT, "desktop/books-server.mjs"), "utf8");
  for (const name of FEATURE_TABLES) {
    assert.match(desktop, new RegExp(`"${name}"`));
  }
  assert.match(desktop, /runSql\("__feature__"/);
  assert.match(desktop, /ensureFeatureTables\(pg\)/);
});
test("feature schema is additive and does not enable a module", () => {
  const src = readFileSync(join(ROOT, "desktop/feature-schema.mjs"), "utf8");
  assert.doesNotMatch(src, /\bdrop\s+table\b/i);
  assert.doesNotMatch(src, /\btruncate\b/i);
  assert.doesNotMatch(src, /\bdelete\s+from\b/i);
  assert.doesNotMatch(src, /module_flags/);
});

test("older books that never opened Tally or CWV can be backed up", async () => {
  const db = await companyWithoutFeatureTables();
  const before = await db.query<{ n: string }>(`select to_regclass('public.tally_maps') as n`);
  assert.equal(before.rows[0].n, null);
  const file = await exportBooksFrom(asSql(db));
  for (const name of FEATURE_TABLES) {
    assert.ok(Array.isArray(file.tables[name]), name);
    assert.equal(file.tables[name].length, name === "year_end_config" || name === "year_end_guard" ? 1 : 0, name);
  }
  assert.equal(file.tables.invoices.length, 2);
  assert.equal(moneySum(file.tables.customers, "balance"), 80);
  assert.equal(moneySum(file.tables.suppliers, "balance"), 15);
  assert.equal(moneySum(file.tables.voucher_lines, "debit"), 150);
  assert.equal(moneySum(file.tables.voucher_lines, "credit"), 150);
  const flags = await db.query<{ module_flags: string }>(`select module_flags from settings where id = 'company'`);
  assert.equal(flags.rows[0].module_flags, '{"tally":false,"cwv":false}');
});

test("schema readiness markers are bookkeeping and are not copied into a company backup", async () => {
  const db = await companyWithoutFeatureTables();
  await db.exec(`create table sjmr_schema_ready (name text primary key, version integer not null)`);
  await db.exec(`insert into sjmr_schema_ready (name, version) values ('books', 7)`);
  const file = await exportBooksFrom(asSql(db));
  assert.equal(file.tables.sjmr_schema_ready, undefined);
  assert.equal(file.tables.invoices.length, 2);
  await db.exec(`create table mystery_books (id text primary key)`);
  await assert.rejects(() => exportBooksFrom(asSql(db)), /mystery_books is not in the backup plan/);
});

test("existing Petty Cash controls, Tally and CWV rows survive schema readiness and restore", async () => {
  const db = await companyWithoutFeatureTables();
  await exportBooksFrom(asSql(db));
  await db.exec(
    `insert into tally_maps (id, kind, source_name, target_code, target_id, target_label) values ('m1','ledger','Sales','4000','a1','Sales')`,
  );
  await db.exec(
    `insert into cwv_maps (id, kind, source_key, target_id, target_code, target_label) values ('y1','customer','9','c1','A101','Sample Harbour')`,
  );
  await db.exec(`insert into petty_cash_controls (id,value) values ('options','{"approval":true}'),('count:p1:2026-12','{"amount":123}'),('approved:2026-12','{"userId":"manager"}')`);
  const file = await exportBooksFrom(asSql(db));
  const again = await exportBooksFrom(asSql(db));
  assert.equal(again.tables.tally_maps.length, 1);
  assert.equal(String(again.tables.tally_maps[0].source_name), "Sales");
  assert.equal(String(again.tables.cwv_maps[0].target_label), "Sample Harbour");
  assert.equal(file.tables.stock_layers.length, 0);

  const restored = await companyWithoutFeatureTables();
  const restoredSql = asSql(restored);
  await ensureFeatureTables(restoredSql);
  const encrypted = await encodeBooksBackup(file);
  assert.equal(backupIsEncrypted(encrypted), true);
  await restoreBooksTables(restoredSql, JSON.parse(await decryptBooksJson(encrypted)));
  const back = await exportBooksFrom(asSql(restored));
  assert.equal(back.tables.invoices.length, 2);
  assert.equal(file.tables.petty_cash_controls.length, 3);
  assert.deepEqual(back.tables.petty_cash_controls, file.tables.petty_cash_controls);
  assert.equal(moneySum(back.tables.voucher_lines, "debit"), moneySum(back.tables.voucher_lines, "credit"));
  assert.equal(moneySum(back.tables.voucher_lines, "debit"), 150);
  assert.equal(moneySum(back.tables.customers, "balance"), 80);
  assert.equal(moneySum(back.tables.suppliers, "balance"), 15);
  assert.equal(back.tables.tally_maps.length, 1);
  assert.equal(String(back.tables.tally_maps[0].target_code), "4000");
  assert.equal(back.tables.cwv_maps.length, 1);
  const flags = await restored.query<{ module_flags: string }>(`select module_flags from settings where id = 'company'`);
  assert.match(flags.rows[0].module_flags, /"tally":false/);
});

test("a missing core financial table still stops the backup", async () => {
  const db = await companyWithoutFeatureTables();
  await db.exec(`drop table invoices`);
  await assert.rejects(() => exportBooksFrom(asSql(db)), /Required table invoices is missing/);
  const stillGone = await db.query<{ n: string }>(`select to_regclass('public.invoices') as n`);
  assert.equal(stillGone.rows[0].n, null);
});

test("a table read failure does not report a complete backup", async () => {
  const db = await companyWithoutFeatureTables();
  const sql = asSql(db);
  const failing = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (/from vouchers t /i.test(text)) throw new Error("vouchers could not be read: disk read failed");
      return sql.query<T>(text, params);
    },
  };
  await assert.rejects(() => exportBooksFrom(failing), /vouchers could not be read/);
});

test("an unclassified business table still stops the backup", async () => {
  const db = await companyWithoutFeatureTables();
  await db.exec(`create table future_sales (id text primary key)`);
  await assert.rejects(() => exportBooksFrom(asSql(db)), /future_sales is not in the backup plan/);
});

test("schema preparation failure stops before a complete backup is returned", async () => {
  const db = await companyWithoutFeatureTables();
  let selects = 0;
  const sql = {
    query: async () => {
      selects += 1;
      throw new Error("books connection closed");
    },
  };
  await assert.rejects(() => exportBooksFrom(sql), /table list could not be read/);
  assert.equal(selects, 1);
  const invoices = await db.query<{ n: number }>(`select count(*)::int as n from invoices`);
  assert.equal(invoices.rows[0].n, 2);
});

test("restore uses the same table copy after feature schema readiness", () => {
  const src = readFileSync(join(ROOT, "src/lib/local-backup.ts"), "utf8");
  const body = src.slice(src.indexOf("export async function importBooksInto"));
  assert.match(body, /prepareFeatureTables\(sql, "Restore"\)/);
  assert.match(body, /restoreBooksTables\(sql, file, \{ expect: open \}\)/);
  assert.match(body, /ensureLedgerSchema/);
  assert.doesNotMatch(src, /catch \{[\s\S]{0,80}tables\[table\] = \[\]/);
});

test("two backups share one schema preparation on the same books", async () => {
  const db = await companyWithoutFeatureTables();
  const sql = asSql(db);
  const [first, second] = await Promise.all([exportBooksFrom(sql), exportBooksFrom(sql)]);
  assert.equal(first.tables.invoices.length, second.tables.invoices.length);
  assert.equal(first.tables.tally_maps.length, 0);
});


 test("backup encryption defaults On for old books, preserves Developer Off and is carried in backups", async () => {
  const db = await companyWithoutFeatureTables();
  try {
    const sql = asSql(db);
    let file = await exportBooksFrom(sql);
    assert.equal(file.tables.settings[0].backup_encryption_enabled, true);
    await db.exec("update settings set backup_encryption_enabled=false where id='company'");
    await ensureFeatureTables(sql);
    file = await exportBooksFrom(sql);
    assert.equal(file.tables.settings[0].backup_encryption_enabled, false);
    assert.equal(backupIsEncrypted(await encodeBooksBackup(file)), false);
  } finally { await db.close(); }
});


test("expense groups and retry references survive backup/restore in foreign-key order", async () => {
  const db = await companyWithoutFeatureTables();
  try {
    const sql = asSql(db);
    await ensureFeatureTables(sql);
    await db.exec("insert into expense_entry_groups(id,name,items,updated_by) values ('g1','Office','[]','Admin')");
    await db.exec("insert into expense_entry_requests(id,user_id,fingerprint,journal_id) values ('req1','admin','fingerprint','v1')");
    await db.exec("insert into expense_entry_preferences(user_id,cash_account) values ('admin','1001')");
    const file = await exportBooksFrom(sql);
    assert.equal(file.tables.expense_entry_preferences.length,1);
    assert.equal(file.tables.expense_entry_groups.length,1);
    assert.equal(file.tables.expense_entry_requests.length,1);
    await restoreBooksTables(sql,file);
    assert.equal((await db.query<{name:string}>("select name from expense_entry_groups where id='g1'")).rows[0].name,'Office');
    assert.equal((await db.query<{journal_id:string}>("select journal_id from expense_entry_requests where id='req1'")).rows[0].journal_id,'v1');
    assert.equal((await db.query<{cash_account:string}>("select cash_account from expense_entry_preferences where user_id='admin'")).rows[0].cash_account,'1001');
    assert.ok(BACKUP_TABLES.indexOf('vouchers') < BACKUP_TABLES.indexOf('expense_entry_requests'));
    const desktop = readFileSync(join(ROOT,"desktop/books-server.mjs"),"utf8");
    const tableList = desktop.slice(desktop.indexOf('const TABLES = ['),desktop.indexOf('const DELETE_ORDER'));
    assert.ok(tableList.indexOf('"vouchers"') < tableList.indexOf('"expense_entry_requests"'));
  } finally { await db.close(); }
});

const OLD = Object.fromEntries(Object.entries(LEGACY_TABLE_RENAMES).map(([oldName, newName]) => [newName, oldName])) as Record<string, string>;
const OLD_INDEX = Object.fromEntries(Object.entries(LEGACY_INDEX_RENAMES).map(([oldName, newName]) => [newName, oldName])) as Record<string, string>;

test("books made before the CWV importer rename keep their imported rows (tables renamed in place, idempotent)", async () => {
  const db = await companyWithoutFeatureTables();
  await db.exec(`create table ${OLD.cwv_maps} (id text primary key, kind text not null, source_key text not null, target_id text not null default '', target_code text not null default '', target_label text not null default '')`);
  await db.exec(`create unique index ${OLD_INDEX.cwv_maps_kind_source} on ${OLD.cwv_maps} (kind, source_key)`);
  await db.exec(`create table ${OLD.cwv_imports} (id text primary key, file_hash text not null default '')`);
  await db.exec(`create table ${OLD.cwv_import_rows} (id text primary key, batch_id text not null, identity text not null, source_table text not null, target_id text not null default '')`);
  await db.exec(`create unique index ${OLD_INDEX.cwv_import_identity} on ${OLD.cwv_import_rows} (identity)`);
  await db.exec(`create table ${OLD.cwv_line_units} (id text primary key, target_line_id text not null default '')`);
  await db.exec(`insert into ${OLD.cwv_maps} (id, kind, source_key, target_id) values ('y1','customer','9','c1')`);
  await db.exec(`insert into ${OLD.cwv_import_rows} (id, batch_id, identity, source_table, target_id) values ('r1','b1','1|kb_transactions|77','kb_transactions','inv-1')`);
  await db.exec(`insert into ${OLD.cwv_imports} (id) values ('b1')`);
  await ensureFeatureTables(asSql(db));
  await ensureFeatureTables(asSql(db));
  const tables = await db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public'");
  const names = new Set(tables.rows.map((row) => row.table_name));
  for (const [oldName, newName] of Object.entries(LEGACY_TABLE_RENAMES)) {
    assert.equal(names.has(oldName), false, `${oldName} renamed`);
    assert.equal(names.has(newName), true, `${newName} present`);
  }
  const rows = await db.query<{ identity: string; target_id: string }>("select identity, target_id from cwv_import_rows");
  assert.deepEqual(rows.rows.map((row) => [row.identity, row.target_id]), [["1|kb_transactions|77", "inv-1"]]);
  const indexes = await db.query<{ indexname: string }>("select indexname from pg_indexes where schemaname = 'public' and tablename like 'cwv_%'");
  const indexNames = indexes.rows.map((row) => row.indexname);
  assert.ok(indexNames.includes("cwv_import_identity") && indexNames.includes("cwv_maps_kind_source") && indexNames.includes("cwv_maps_pkey"), indexNames.join(","));
  assert.ok(indexNames.every((name) => name.startsWith("cwv_")), indexNames.join(","));
  await assert.rejects(() => db.exec(`insert into cwv_import_rows (id, batch_id, identity, source_table) values ('r2','b2','1|kb_transactions|77','kb_transactions')`));
  const file = await exportBooksFrom(asSql(db));
  assert.equal(file.tables.cwv_maps.length, 1);
  assert.equal(file.tables.cwv_import_rows.length, 1);
});

test("an old backup with the pre-rename importer tables restores into the CWV tables", async () => {
  const source = await companyWithoutFeatureTables();
  await ensureFeatureTables(asSql(source));
  await source.exec(`insert into cwv_maps (id, kind, source_key, target_id, target_code, target_label) values ('y1','customer','9','c1','A101','Sample Harbour')`);
  await source.exec(`insert into cwv_import_rows (id, batch_id, identity, source_table, target_id) values ('r1','b1','1|kb_transactions|77','kb_transactions','inv-1')`);
  const file = await exportBooksFrom(asSql(source));
  const tables = file.tables as Record<string, unknown[]>;
  for (const [oldName, newName] of Object.entries(LEGACY_TABLE_RENAMES)) {
    tables[oldName] = tables[newName];
    delete tables[newName];
  }
  const legacy = JSON.parse(JSON.stringify(file));
  assert.equal(renameLegacyBackupTables(JSON.parse(JSON.stringify(file))).tables.cwv_maps.length, 1);
  const restored = await companyWithoutFeatureTables();
  const restoredSql = asSql(restored);
  await ensureFeatureTables(restoredSql);
  await restoreBooksTables(restoredSql, legacy);
  const back = await exportBooksFrom(restoredSql);
  assert.equal(back.tables.cwv_maps.length, 1);
  assert.equal(String(back.tables.cwv_maps[0].target_label), "Sample Harbour");
  assert.equal(String(back.tables.cwv_import_rows[0].identity), "1|kb_transactions|77");
  for (const oldName of Object.keys(LEGACY_TABLE_RENAMES)) assert.equal(oldName in back.tables, false);
});

test("restore rejects absent, null and malformed core tables before deleting any books", async () => {
  const db = await companyWithoutFeatureTables();
  try {
    const sql = asSql(db), file = await exportBooksFrom(sql);
    for (const value of [undefined, null, {}, "invalid"]) {
      const incomplete = structuredClone(file);
      if (value === undefined) delete incomplete.tables.invoices;
      else incomplete.tables.invoices = value as unknown as Record<string, unknown>[];
      await assert.rejects(() => restoreBooksTables(sql, incomplete), /invoices.*missing|invoices.*array|incomplete/i);
      assert.equal(Number((await db.query<{n:number}>("select count(*) as n from invoices")).rows[0].n), 2);
    }
    const incomplete = structuredClone(file);
    incomplete.tables.invoices = [null as unknown as Record<string, unknown>];
    await assert.rejects(() => restoreBooksTables(sql, incomplete), /row|incomplete/i);
  } finally { await db.close(); }
});

test("JSON export stays on one committed snapshot across a concurrent save and preserves numeric precision", async () => {
  const db = await companyWithoutFeatureTables();
  try {
    await db.exec("alter table invoices add column exact_amount numeric(30,10); alter table invoices add column exact_id bigint; update invoices set exact_amount=12345678901234567890.1234567890, exact_id=9007199254740993 where id='inv1'");
    let changed = false;
    const sql = {query: async <T>(text:string, params:unknown[] = []):Promise<T[]> => {
      const rows = (await db.query<T>(text,params)).rows;
      if (!changed && /from customers t /i.test(text)) {
        changed = true;
        await db.exec("begin; insert into invoices(id) values('concurrent'); update customers set balance=balance+100 where id='c1'; commit");
      }
      return rows;
    }};
    const file = await exportBooksFrom(sql);
    assert.equal(changed,true,"a save really committed at a backup query boundary");
    const hasNew = file.tables.invoices.some(row=>row.id==='concurrent');
    assert.equal(Number(file.tables.customers[0].balance),hasNew?180:80,"tables must come from the same revision");
    assert.equal(String(file.tables.invoices.find(row=>row.id==='inv1')?.exact_amount),"12345678901234567890.1234567890");
    assert.equal(String(file.tables.invoices.find(row=>row.id==='inv1')?.exact_id),"9007199254740993");
  } finally { await db.close(); }
});

test("legacy compatibility never silently discards a newer populated table",async()=>{
 const db=await companyWithoutFeatureTables();
 try{
  const sql=asSql(db);await ensureFeatureTables(sql);
  await db.exec("insert into expense_entry_groups(id,name,items,updated_by) values('keep-group','Retained group','[]','Admin')");
  const older=await exportBooksFrom(sql);delete older.table_manifest;delete older.tables.expense_entry_groups;
  await assert.rejects(()=>restoreBooksTables(sql,older),/expense_entry_groups.*holds data|missing expense_entry_groups/i);
  assert.equal((await db.query<{name:string}>("select name from expense_entry_groups where id='keep-group'")).rows[0].name,'Retained group');
 }finally{await db.close();}
});

test("snapshot backup restores JSON replay results, arrays and exact values without coercion",async()=>{
 const db=await companyWithoutFeatureTables();
 try{
  const sql=asSql(db);
  await db.exec("alter table invoices add column replay_result jsonb;alter table invoices add column tags text[];update invoices set replay_result='{\"id\":\"saved\",\"lines\":[1,2]}',tags=array['one','two,three'] where id='inv1'");
  const file=await exportBooksFrom(sql);await restoreBooksTables(sql,file);
  const row=(await db.query<{replay_result:unknown;tags:string[]}>("select replay_result,tags from invoices where id='inv1'")).rows[0];
  assert.deepEqual(row.replay_result,{id:'saved',lines:[1,2]});assert.deepEqual(row.tags,['one','two,three']);
 }finally{await db.close();}
});

test("a JSON column holding a plain string, number, array, object or JSON null survives export and restore (move to PostgreSQL stopped on a string result)",async()=>{
 const db=await companyWithoutFeatureTables();
 try{
  const sql=asSql(db);
  await db.exec("alter table invoices add column replay_result jsonb;insert into invoices(id) values ('inv3'),('inv4'),('inv5');update invoices set replay_result='\"INV/2026/0001\"' where id='inv1';update invoices set replay_result='[1,2,3]' where id='inv2';update invoices set replay_result='5' where id='inv3';update invoices set replay_result='{\"a\":[{\"b\":\"c\"}],\"s\":\"x\"}' where id='inv4'");
  const want=(await db.query<{id:string;r:string|null}>("select id, replay_result::text as r from invoices order by id")).rows;
  const file=await exportBooksFrom(sql);
  await restoreBooksTables(sql,file);
  const got=(await db.query<{id:string;r:string|null}>("select id, replay_result::text as r from invoices order by id")).rows;
  assert.deepEqual(got,want);
  // an older file (no manifest; the JSON may already be text, as the native engine returns it) restores the same values
  const legacy=JSON.parse(JSON.stringify(file));delete legacy.table_manifest;
  for(const row of legacy.tables.invoices){if(row.id==="inv4")row.replay_result=JSON.stringify(row.replay_result);}
  await restoreBooksTables(sql,legacy);
  assert.deepEqual((await db.query<{id:string;r:string|null}>("select id, replay_result::text as r from invoices order by id")).rows,want);
  assert.equal(jsonColumnValue("INV/1",true),'"INV/1"');assert.equal(jsonColumnValue('{"a":1}',false),'{"a":1}');assert.equal(jsonColumnValue("INV/1",false),'"INV/1"');
  assert.equal(jsonColumnValue([1,2],true),"[1,2]");assert.equal(jsonColumnValue(null,true),null);
 }finally{await db.close();}
});

test("export reads a big table in parts of BACKUP_CHUNK_ROWS rows and keeps every row once, in id order (a jsonb value is limited to 255 MB)",async()=>{
 const db=await companyWithoutFeatureTables();
 try{
  const sql=asSql(db);
  const total=BACKUP_CHUNK_ROWS*2+345;
  await db.exec(`insert into invoices(id) select 'big'||lpad(g::text,6,'0') from generate_series(1,${total}) g`);
  const file=await exportBooksFrom(sql);
  const ids=file.tables.invoices.map((r)=>String(r.id));
  assert.equal(ids.length,total+2);
  assert.deepEqual(ids,[...ids].sort((a,b)=>(a<b?-1:a>b?1:0)));
  assert.equal(new Set(ids).size,ids.length);
  assert.deepEqual(file.tables.suppliers.map((r)=>r.id),["s1"]);
  assert.deepEqual(file.tables.employees??[],[]);
 }finally{await db.close();}
});

test("a pre-manifest backup restores into an empty company with newer default units",async()=>{
 const db=await companyWithoutFeatureTables();
 try{
  const sql=asSql(db),older=await exportBooksFrom(sql);delete older.table_manifest;delete older.tables.item_units;
  await db.exec("delete from voucher_lines;delete from vouchers;delete from invoices;delete from customers;delete from suppliers;insert into item_units(id)values('default-unit')");
  await restoreBooksTables(sql,older);
  assert.equal(Number((await db.query<{n:number}>("select count(*) as n from invoices")).rows[0].n),2);
 }finally{await db.close();}
});


test("older backups without save_requests restore while missing business tables remain protected", async () => {
 const db=await companyWithoutFeatureTables();
 try {
  const sql=asSql(db);await ensureFeatureTables(sql);
  const older=await exportBooksFrom(sql);delete older.table_manifest;delete older.tables.save_requests;
  await db.exec("insert into save_requests(request_id,user_id,kind,state,result) values('setup-save','Admin','settings.saveCompany','done','true')");
  await restoreBooksTables(sql,older);
  assert.equal((await db.query<{n:number}>("select count(*)::int as n from save_requests")).rows[0].n,0);
  assert.equal((await db.query<{n:number}>("select count(*)::int as n from invoices")).rows[0].n,2);
  await db.exec("insert into expense_entry_groups(id,name,items,updated_by) values('keep','Keep','[]','Admin')");
  delete older.tables.expense_entry_groups;
  await assert.rejects(()=>restoreBooksTables(sql,older),/expense_entry_groups.*holds data/i);
  assert.equal((await db.query<{n:number}>("select count(*)::int as n from expense_entry_groups")).rows[0].n,1);
 } finally {await db.close();}
});
