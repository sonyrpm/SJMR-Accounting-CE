import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
const source=process.env.SJMR_TEST_REPO || path.resolve(import.meta.dirname,'..');
const {TABLES,exportBooksFrom,restoreBooksTables}=await import(pathToFileURL(path.join(source,'src/lib/local-backup.ts')).href);
const {FEATURE_TABLES}=await import(pathToFileURL(path.join(source,'desktop/feature-schema.mjs')).href);
async function books(){
 const db=new PGlite();
 for(const name of TABLES){
  if(FEATURE_TABLES.includes(name))continue;
  if(name==='settings')await db.exec("create table settings(id text primary key,module_flags text not null default '{}')");
  else if(name==='customers'||name==='suppliers')await db.exec(`create table ${name}(id text primary key,balance double precision not null default 0)`);
  else if(name==='voucher_lines')await db.exec('create table voucher_lines(id text primary key,voucher_id text,debit double precision not null default 0,credit double precision not null default 0)');
  else await db.exec(`create table ${name}(id text primary key)`);
 }
 await db.exec("insert into settings(id,module_flags)values('company','{}');alter table invoices add column detail jsonb,add column tags text[],add column exact numeric(30,9),add column counter bigint,add column label text default 'default'");
 return db;
}
const wrap=db=>({query:async(text,params=[]) => (await db.query(text,params)).rows});

test('restore batches real table rows while preserving typed JSON, arrays, exact numbers, omitted defaults and rollback',async()=>{
 const db=await books();
 try{
  const sql=wrap(db),file=await exportBooksFrom(sql);
  const shapes=['plain string','null',false,42,[1,'two'],{nested:[1,null]},null];
  const data=Array.from({length:1100},(_,i)=>({id:'r'+String(i).padStart(5,'0'),detail:shapes[i%shapes.length],tags:['one','two,three'],exact:'9007199254740993.123456789',counter:'9007199254740993',label:'explicit'}));
  const huge='large JSON value '.repeat(20000);
  file.tables.invoices=[...data,{id:'z-default',detail:'defaulted'},{detail:false,id:'z-null',label:null},{id:'z-huge-1',detail:huge},{id:'z-huge-2',detail:huge}];
  const inserts=[];
  await restoreBooksTables({query:async(text,params=[])=>{if(/^insert into invoices /i.test(text))inserts.push({text,params});return sql.query(text,params);}},file);
  const actual=await sql.query("select id,detail,tags,exact::text as exact,counter::text as counter,label from invoices where id like 'r%' order by id");
  assert.deepEqual(actual,data);
  assert.equal((await sql.query("select label from invoices where id='z-default'"))[0].label,'default');
  assert.equal((await sql.query("select label from invoices where id='z-null'"))[0].label,null);
  assert.equal((await sql.query("select detail from invoices where id='z-huge-2'"))[0].detail,huge);
  assert.ok(inserts.length < data.length/2,`restore should use several rows per INSERT, not ${inserts.length} row queries`);
  assert.ok(inserts.every(r=>r.params.length<=60000),'prepared parameter counts stay bounded');
  for(const entry of inserts.filter(r=>r.params.some(v=>typeof v==='string'&&v.includes('large JSON value'))))assert.equal(entry.params.length,2,'oversized values keep single-row query behavior');
  const snapshot=async()=>sql.query('select to_jsonb(t) as row from invoices t order by id');
  const before=await snapshot();
  const bad=JSON.parse(JSON.stringify(file));bad.tables.invoices.push({...bad.tables.invoices[0]});
  await assert.rejects(()=>restoreBooksTables(sql,bad),/duplicate key|unique/i);
  assert.deepEqual(await snapshot(),before,'a later batch failure rolls back all earlier inserts and deletes');
  const missing=JSON.parse(JSON.stringify(file));delete missing.tables.invoices;
  await assert.rejects(()=>restoreBooksTables(sql,missing),/incomplete|missing/i);
  assert.deepEqual(await snapshot(),before,'manifest validation still precedes deletion');
  const legacy=JSON.parse(JSON.stringify(file));delete legacy.table_manifest;
  legacy.tables.invoices=[{id:'legacy-object',detail:'{"legacy":true}'},{id:'legacy-array',detail:'[1,2]'},{id:'legacy-text',detail:'plain'}];
  await restoreBooksTables(sql,legacy);
  assert.deepEqual(await sql.query('select id,detail from invoices order by id'),[{id:'legacy-array',detail:[1,2]},{id:'legacy-object',detail:{legacy:true}},{id:'legacy-text',detail:'plain'}]);
 }finally{await db.close();}
});
