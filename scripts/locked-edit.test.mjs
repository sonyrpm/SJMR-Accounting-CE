import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
function loader(overrides={}) {
  const cache=new Map();
  function load(file) {
    file=path.resolve(file);
    if(cache.has(file))return cache.get(file).exports;
    const mod={exports:{}};cache.set(file,mod);
    const source=ts.transpileModule(fs.readFileSync(file,"utf8"),{fileName:file.endsWith(".mjs")?file+".ts":file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const require=(name)=>{
      if(name in overrides)return overrides[name];
      if(name==="clsx")return {clsx:(...a)=>a.flat().filter(Boolean).join(" "),default:(...a)=>a.flat().filter(Boolean).join(" ")};
      if(name==="@noble/hashes/sha2.js")return {sha256:b=>new Uint8Array(createHash("sha256").update(b).digest()),sha512:b=>new Uint8Array(createHash("sha512").update(b).digest())};
      if(["@/lib/local-db","@/lib/auth/client","@/lib/multiplayer/p2p"].includes(name))return {};
      if(name.startsWith("@noble/")||/backup-codec/.test(name))return {};
      if(name==="tailwind-merge")return {twMerge:(...a)=>a.filter(Boolean).join(" ")};
      let f=name.startsWith("@/")?path.join(root,"src",name.slice(2)):name.startsWith(".")?path.resolve(path.dirname(file),name):null;
      if(!f)throw Error("Unexpected dependency "+name);
      if(!path.extname(f))f+=".ts";
      return load(f);
    };
    vm.runInNewContext(source,{module:mod,exports:mod.exports,require,console,Intl,Date,crypto:{randomUUID},setTimeout,clearTimeout,URL,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer},{filename:file});
    return mod.exports;
  }
  return file=>load(path.join(root,file));
}

async function fixture(t) {
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(fs.readFileSync(path.join(root,"migrations/0002_schema.sql"),"utf8"));
  await db.exec(`
    alter table accounts add column account_kind text default '';
    alter table invoices add column vat_kind text default 'STANDARD';
    alter table invoices add column place_of_supply_name text;
    alter table invoices add column place_of_supply_id text;
    alter table credit_notes add column place_of_supply_name text;
    alter table credit_notes add column place_of_supply_id text;
    create table places_of_supply(id text primary key,code text,name text);
    insert into places_of_supply values ('DXB','DXB','Dubai');
    alter table purchases add column vat_kind text default 'STANDARD';
    create table debit_notes(id text primary key,supplier_id text,debit_note_no text,debit_date date,amount double precision,vat_amount double precision,rc_vat_amount double precision,place_of_supply_name text);
    alter table voucher_lines add column job_id text;
    alter table vouchers add column jv_no text;
    alter table voucher_lines add column party_type text;
    alter table voucher_lines add column party_id text;
    alter table voucher_lines add column party_name text;
    alter table voucher_lines add column cheque_no text;
    alter table voucher_lines add column cheque_date date;
    alter table vouchers add column reversal_of text;
    alter table vouchers add column reversed_by text;
    alter table vouchers add column status text;
    alter table vouchers add column journal_kind text;
    alter table vouchers add column version integer;
    alter table vouchers add column replacement_of text;
    alter table vouchers add column replaced_by text;
    alter table vouchers add column reversal_reason text;
    insert into settings(id,company_name,vat_trn,currency) values ('company','Test company','100000000000003','AED');
    insert into staff_users(id,user_id,name,role,permissions,is_active) values ('bh','behalf-user','Behalf User','ACCOUNTANT','{}',true);
    insert into customers(id,customer_code,name) values ('c','C1','Customer');
    insert into suppliers(id,supplier_code,name) values ('s','S1','Supplier');
    insert into accounts(id,code,name,type,account_kind) values
    ('out','6014','Output','LIABILITY',''),('in','2010','Input','ASSET',''),
    ('fta','6017','Federal Tax Authority - Payable','LIABILITY',''),
    ('bank','1001','Bank','ASSET','bank'),('cash','1002','Cash','ASSET','cash'),
    ('rev','10000','Sales','REVENUE',''),('exp','11001','Expense','EXPENSE',''),
    ('bad','6999','Inactive','LIABILITY','');
    update accounts set is_active=false where id='bad';
  `);
  let failAudit=false,regime="AE",user="ADMIN";
  const sql={query:async(q,p=[]) => (await db.query(q,p)).rows};
  const createLocalFn=()=>({middleware(){return this;},validator(v){this.v=v;return this;},handler(h){const v=this.v;return (i)=>h({data:v?v(i?.data):i?.data,context:{userId:user}});}});
  const auth={requireModule:async(s,id,m,a)=>{if(id==="SALES"||(id==="VIEWER"&&a!=="view"))throw Error("Permission denied");return {user_id:id,name:id,role:id,permissions:{}};},writeAudit:async(s,staff,o)=>{if(failAudit)throw Error("audit unavailable");await sql.query("insert into audit_logs(id,user_id,action,entity_type,entity_id,amount) values ($1,$2,$3,$4,$5,$6)",[randomUUID(),staff.user_id,o.action,o.entityType,o.entityId,o.amount]);}};
  const overrides={
    "@/lib/ensure-seed":{ensureSeeded:async()=>{}},"@/lib/tax/active":{primeActiveRegime:async()=>{}},
    "@/lib/local-fn":{createLocalFn},"@/lib/auth/middleware":{authMiddleware:{}},
    "@/lib/staff":auth,"@/lib/permissions":{hasPerm:(p,m,a,r)=>r==="ADMIN"||r==="SUPERADMIN"},
    "@/lib/module-flags":{moduleInLicence:()=>true},
    "@/lib/tax/uae-only":{assertUaeBooks:()=>{if(regime!=="AE")throw Error("UAE only");}},
    "@/lib/tax/meta":{activeRegime:()=>regime,packMeta:()=>({currencyDecimals:2,accounts:{input:"2010",output:"6014"}})},
    "@/lib/tax/packs/ae/seed":{AE_SEED:{added:[{name:"Federal Tax Authority - Payable"}]}},
    "@/lib/server/helpers":{isUniqueViolation:e=>e?.code==="23505"},
    "./helpers":{withDocSave:async(key,fn)=>fn(),getSettings:async()=>({...((await sql.query("select admin_locked_edit_enabled, admin_journal_edit_enabled from settings where id='company'"))[0]||{}),company_name:"Test company",vat_trn:"100000000000003",currency:"AED"})},
    "@/lib/places-schema":{ensurePlaces:async()=>{}},
    "@/lib/job-engine":{isMissingJobColumnError:()=>false},
    "@/lib/ids":{nid:randomUUID},
  };
  const app=loader(overrides)("src/lib/app-db.ts");
  overrides["@/lib/app-db"]={...app,appSql:async()=>sql};
  const load=loader(overrides);
  const journal=load("src/lib/journal.ts"),schema=load("desktop/feature-schema.mjs");
  await schema.ensureTaxReturnTables(sql);
  await db.exec(fs.readFileSync(path.join(root,"migrations/0111_admin_journal_edit.sql"),"utf8"));
  await db.exec(fs.readFileSync(path.join(root,"migrations/0078_admin_locked_edit.sql"),"utf8"));
  const api=load("src/lib/server/tax-settlement.ts");
  const dashboard=load("src/lib/server/dashboard-tasks.ts");
  const call=async(name,data,role="ADMIN")=>{user=role;return api[name]({data});};
  async function docs(output=500,input=200) {
    await sql.query(`insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,status,vat_kind,place_of_supply_id,place_of_supply_name) values ('i','INV1','2026-06-15','c',10000,$1,'UNPAID','STANDARD','DXB','Dubai')`,[output]);
    await sql.query(`insert into purchases (id,purchase_no,supplier_id,purchase_date,supplier_inv_no,subtotal,discount,vat_amount,vat_kind,status) values ('p','PUR1','s','2026-06-16','BILL1',4000,0,$1,'STANDARD','UNPAID')`,[input]);
    if(output)await journal.postJournalEntry(sql,{date:"2026-06-15",sourceType:"Invoice",sourceId:"i",lines:[{code:"1001",debit:output},{code:"6014",credit:output}]});
    if(input)await journal.postJournalEntry(sql,{date:"2026-06-16",sourceType:"Purchase",sourceId:"p",lines:[{code:"2010",debit:input},{code:"1001",credit:input}]});
  }
  const period={from:"2026-04-01",to:"2026-06-30",date:"2026-07-01",authorityCode:"6017"};
  async function submission(extra={}) {const p=await call("previewTaxReturnSubmission",{...period,...extra});return {requestId:randomUUID(),...period,reference:"FTA-RETURN-1",snapshot:p.snapshot,confirmed:true,noPriorJournal:true,...extra};}
  const sums=()=>sql.query("select voucher_id,sum(debit) as dr,sum(credit) as cr from voucher_lines group by voucher_id");
  const status=()=>api.taxReturnStatus(sql,period.from,period.to,"2026-10-15");
  const dashboardStatus=async()=>{
    await sql.query("insert into dashboard_preferences(id,value) values ('vat-periods',$1) on conflict(id) do update set value=excluded.value",[JSON.stringify({auto:false,currentFrom:"2026-07-01",currentTo:"2026-09-30",previousFrom:period.from,previousTo:period.to})]);
    user="ADMIN";return (await dashboard.getDashboardVatQuarters()).previous;
  };
  return {sql,journal,call,docs,period,submission,sums,status,dashboardStatus,dashboard,load,overrides,setUser:v=>{user=v;},setRegime:v=>{regime=v;},failAudit:v=>{failAudit=v;}};
}

function ledgerFor(f) {
  f.overrides['@/lib/server/hi-sec']={requireHiSec:async()=>{}};
  f.overrides['@/lib/server/pdc']={capturePdcFromManualJournal:async()=>{}};
  f.overrides['./jobs']={assertOpenJobs:async()=>{},jobAccess:async()=>({active:false})};
  Object.assign(f.overrides['./helpers'],{sameDate:(a,b)=>String(a||'').slice(0,10)===String(b||'').slice(0,10),sameText:(a,b)=>String(a||'')===String(b||''),sameMoney:(a,b)=>Number(a||0)===Number(b||0),allocateJvNo:async()=> 'JV-NEW'});
  return f.load('src/lib/server/ledger.ts');
}
const editLines=[{code:'1001',debit:20,credit:0},{code:'1002',debit:0,credit:20}];

test('locked edit role matrix defaults off; document routes and historical rows are explicit',()=>{
 const p=loader()('src/lib/locked-edit.ts');
 for(const role of ['ADMIN','ACCOUNTANT','SALES','VIEWER',undefined])assert.equal(p.canEditLockedTransactions(role),false);
 assert.equal(p.canEditLockedTransactions('SUPERADMIN'),true);
 assert.equal(p.canEditLockedTransactions('ADMIN',{admin_locked_edit_enabled:true}),true);
 assert.equal(p.canEditLockedTransactions('ACCOUNTANT',{admin_locked_edit_enabled:true}),false);
 assert.equal(p.canEditLockedTransactions('ADMIN',{admin_locked_edit_enabled:'true'}),false);
 for(const [source,route] of Object.entries({Invoice:'invoices',Purchase:'purchases',Receipt:'receipts',VendorPayment:'vendor-payments'}))assert.equal(p.sourceEditTarget(source,'a/b'),`/${route}/a%2Fb`);
 assert.equal(p.sourceEditTarget('Tally','x'),'');assert.equal(p.sourceEditTarget('Invoice',''),'');
 for(const row of [{reversed_by:'r'},{reversal_of:'o'},{voucher_type:'REVERSAL'},{status:'VOID'},{journal_kind:'REVERSAL'}])assert.equal(p.journalIsHistory(row),true);
});

test('Administrator switch (Community Edition) persists per company, validates booleans and rolls back when audit fails',async t=>{
 const f=await fixture(t),api=f.load('src/lib/server/locked-edit.ts');
 const enabled=async()=> (await f.sql.query("select admin_locked_edit_enabled as e from settings where id='company'"))[0].e;
 assert.equal(await enabled(),false);
 for(const role of ['ACCOUNTANT','VIEWER']){f.setUser(role);await assert.rejects(api.setAdminLockedEdit({data:{enabled:true}}),/Only the administrator|permission/i);assert.equal(await enabled(),false);}
 f.setUser('SUPERADMIN');assert.throws(()=>api.setAdminLockedEdit({data:{enabled:'true'}}),/On or Off/);
 await api.setAdminLockedEdit({data:{enabled:true}});assert.equal(await enabled(),true);
 f.failAudit(true);await assert.rejects(api.setAdminLockedEdit({data:{enabled:false}}),/audit unavailable/);assert.equal(await enabled(),true);
 f.failAudit(false);await api.setAdminLockedEdit({data:{enabled:false}});assert.equal(await enabled(),false);
 assert.equal((await f.sql.query("select count(*)::int as n from audit_logs where action='ADMIN_LOCKED_EDIT_ACCESS'"))[0].n,2);
});

test('standalone imported JV edits preserve provenance, reversals and balanced accounts; Admin cannot delete them',async t=>{
 const f=await fixture(t),ledger=ledgerFor(f);
 for(const source of ['Tally','vyb migration']) {
  await f.sql.query("update settings set admin_locked_edit_enabled=false where id='company'");
  const old=await f.journal.postJournalEntry(f.sql,{date:'2020-01-01',refNo:'IMPORT-1',sourceType:source,sourceId:`original-${source}`,lines:[{code:'1001',debit:10},{code:'1002',credit:10}]});
  const edit={id:old.id,date:'2019-12-31',refNo:'CORRECTED',lines:editLines};
  f.setUser('ADMIN');await assert.rejects(ledger.saveJournal({data:edit}),/locked/);
  assert.equal((await ledger.getJournal({data:{id:old.id}})).editable,false);
  f.setUser('SUPERADMIN');assert.equal((await ledger.getJournal({data:{id:old.id}})).editable,true);
  await assert.rejects(ledger.saveJournal({data:edit}),/Choose the user/);
  const replacement=await ledger.saveJournal({data:{...edit,behalf:{userId:'behalf-user'}}});
  const row=(await f.sql.query('select * from vouchers where id=$1',[replacement.id]))[0];
  assert.equal(row.source_type,source);assert.equal(row.source_id,`original-${source}`);
  assert.equal(new Date(row.voucher_date).toISOString().slice(0,10),'2019-12-31');
  assert.ok((await f.sql.query('select reversed_by from vouchers where id=$1',[old.id]))[0].reversed_by);
  assert.equal((await ledger.getJournal({data:{id:old.id}})).editable,false);
  await assert.rejects(ledger.saveJournal({data:{...edit,behalf:{userId:'behalf-user'}}}),/history/);
  f.setUser('ADMIN');await assert.rejects(ledger.deleteJournal({data:{id:replacement.id}}),/locked/);f.setUser('SUPERADMIN');
  await f.sql.query("update settings set admin_locked_edit_enabled=true where id='company'");f.setUser('ADMIN');
  const second=await ledger.saveJournal({data:{...edit,id:replacement.id,date:'2019-12-30'}});assert.ok(second.id);
 }
 for(const v of await f.sums())assert.ok(Math.abs(v.dr-v.cr)<1e-8);
});

test('generated document journals open original screens and reject direct JV edits for Admin; the Developer may edit and delete them (Fix 137)',async t=>{
 const f=await fixture(t),ledger=ledgerFor(f);f.setUser('SUPERADMIN');
 for(const source of ['Invoice','Purchase','Receipt','VendorPayment']){
  const old=await f.journal.postJournalEntry(f.sql,{date:'2020-01-01',sourceType:source,sourceId:'doc',lines:[{code:'1001',debit:10},{code:'1002',credit:10}]});
  const detail=await ledger.getJournal({data:{id:old.id}});assert.equal(detail.editable,true);assert.equal(detail.locked,true);assert.ok(detail.sourceEditPath.endsWith('/doc'));
  f.setUser('ADMIN');
  await assert.rejects(ledger.saveJournal({data:{id:old.id,date:'2020-01-02',lines:editLines}}),/original transaction/);
  await assert.rejects(ledger.deleteJournal({data:{id:old.id}}),/locked/);
  f.setUser('SUPERADMIN');
 }
 // Fix 137: the Developer can edit (reverse and replace, same source) and delete any journal. This fixture has no document tables,
 // so a source that is not linked to a document table is used for the posting itself.
 f.setUser('SUPERADMIN');
 const other=await f.journal.postJournalEntry(f.sql,{date:'2020-01-01',sourceType:'Settlement',sourceId:'x1',lines:[{code:'1001',debit:10},{code:'1002',credit:10}]});
 const changed=await ledger.saveJournal({data:{id:other.id,date:'2020-01-02',lines:editLines,behalf:{userId:'behalf-user',reason:'client asked'}}});
 assert.equal((await f.sql.query('select source_type from vouchers where id=$1',[changed.id]))[0].source_type,'Settlement');
 assert.ok((await f.sql.query('select reversed_by from vouchers where id=$1',[other.id]))[0].reversed_by);
 await ledger.deleteJournal({data:{id:changed.id,behalf:{userId:'behalf-user'}}});
 const audits=await f.sql.query("select user_id from audit_logs where action in ('UPDATE_JOURNAL','DELETE_JOURNAL') order by created_at");
 assert.ok(audits.length>=2);for(const a of audits)assert.equal(a.user_id,'behalf-user','the audit shows the user chosen, never the Developer');
 assert.ok((await f.sql.query('select reversed_by from vouchers where id=$1',[changed.id]))[0].reversed_by);
 for(const v of await f.sums())assert.ok(Math.abs(v.dr-v.cr)<1e-8);
});

test('allocation-only settlements and notes block document deletion; missing old tables do not',async t=>{
 const db=new PGlite();t.after(()=>db.close());const sql={query:async(q,p=[]) => (await db.query(q,p)).rows};
 const p=loader()('src/lib/locked-edit.ts');await p.assertUnlockedDocumentDelete(sql,'invoice','i');
 await db.exec('create table receipt_allocations(invoice_id text); create table vendor_payment_allocations(purchase_id text); create table debit_notes(purchase_id text)');
 await p.assertUnlockedDocumentDelete(sql,'invoice','i');await p.assertUnlockedDocumentDelete(sql,'purchase','p');
 await db.exec("insert into receipt_allocations values ('i');insert into vendor_payment_allocations values ('p');insert into debit_notes values ('p2')");
 await assert.rejects(p.assertUnlockedDocumentDelete(sql,'invoice','i'),/locked/);
 await assert.rejects(p.assertUnlockedDocumentDelete(sql,'purchase','p'),/locked/);
 await assert.rejects(p.assertUnlockedDocumentDelete(sql,'purchase','p2'),/locked/);
 await p.assertUnlockedDocumentDelete(sql,'invoice','other');
 await db.exec('alter table receipt_allocations rename column invoice_id to broken');await assert.rejects(p.assertUnlockedDocumentDelete(sql,'invoice','other'),/invoice_id/);
});

test('staff SQL cannot self-grant the Developer exception',async()=>{
 const {staffSqlGuard}=await import('../desktop/sql-guard.mjs');
 for(const role of ['ADMIN','ACCOUNTANT','SALES'])for(const text of ["update settings set admin_locked_edit_enabled=true where id='company'","insert into settings(id,admin_locked_edit_enabled) values ('company',true)"]){assert.equal(staffSqlGuard({role,text}).ok,false);}
 assert.equal(staffSqlGuard({role:'SUPERADMIN',text:"update settings set admin_locked_edit_enabled=true where id='company'"}).ok,true);
});

test('ordinary Settings saves cannot grant or revoke the Developer permission',async t=>{
 const f=await fixture(t);
 f.overrides['@/lib/password']={hashPassword:async()=>{throw Error('unexpected password change');}};
 f.overrides['./pdc']={loadPdcSummary:async()=>({})};
 f.overrides['@/lib/permissions']={...loader()('src/lib/permissions.ts'),...f.overrides['@/lib/permissions']};
 const masters=f.load('src/lib/server/masters.ts');
 for(const role of ['ADMIN','SUPERADMIN']){f.setUser(role);await assert.rejects(masters.saveSettings({data:{admin_locked_edit_enabled:true}}),/Developer locked-transaction/);}
 assert.equal((await f.sql.query("select admin_locked_edit_enabled as e from settings where id='company'"))[0].e,false);
});

test('General Journal Edit navigates to the source screen and surfaces navigation failures',async()=>{
 const file=path.join(root,'src/routes/_authed/journals.tsx');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let fn;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='openEdit')fn=node;ts.forEachChild(node,visit);}visit(source);assert.ok(fn);
 const code=ts.transpileModule(fn.getText(source),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 let detail={editable:true,sourceEditPath:'/invoices/inv-1'},error='',opened=[];
 const env={docWindowKey:loader()('src/lib/doc-ref.ts').docWindowKey,setErr:v=>{error=v;},getJournal:async()=>detail,openAppPath:async(...args)=>{opened.push(args);return 'Window unavailable';}};
 vm.createContext(env);vm.runInContext(code+';this.edit=openEdit',env);
 await env.edit('j1');assert.equal(opened[0][0],'/invoices/inv-1');assert.equal(error,'Window unavailable');
 detail={editable:false,sourceEditPath:''};await env.edit('j1');assert.equal(opened.length,1);assert.match(error,/locked/);
});

test('journal search reads account codes/names, party and line narration, dates and literal characters before paging',async t=>{
 const f=await fixture(t),ledger=ledgerFor(f);
 const a=await f.journal.postJournalEntry(f.sql,{date:'2026-01-31',refNo:'RETURN-NOV',narration:'100% complete',sourceType:'Manual',lines:[{code:'1001',debit:1234.56,narration:'pump service'},{code:'1002',credit:1234.56}]});
 await f.sql.query("update voucher_lines set party_name='Acme Trading' where voucher_id=$1",[a.id]);
 const b=await f.journal.postJournalEntry(f.sql,{date:'2026-02-01',refNo:'AUTO',sourceType:'Invoice',sourceId:'test-invoice',lines:[{code:'1001',debit:50},{code:'1002',credit:50}]});
 const tax=await f.journal.postJournalEntry(f.sql,{date:'2026-02-02',refNo:'TAX-CLOSE',sourceType:'TaxReturnSettlement',lines:[{code:'6014',debit:10},{code:'6017',credit:10}]});
 const legacy=await f.journal.postJournalEntry(f.sql,{date:'2026-02-03',refNo:'OLD-TAX',sourceType:'Manual',lines:[{code:'1001',debit:5},{code:'6017',credit:5}]});
 const ids=async data=>(await ledger.listJournals({data})).map(x=>x.id);
 for(const q of ['1001 Acme','Bank pump','31/01/2026','1,234.56','100%','pump service'])assert.deepEqual(await ids({q}),[a.id],q);
 assert.deepEqual(await ids({q:'no match'}),[]);
 assert.deepEqual(await ids({accountCode:'6014'}),[tax.id]);
 assert.deepEqual(await ids({kind:'manual'}),[a.id]);
 assert.deepEqual(await ids({kind:'auto'}),[b.id]);
 assert.deepEqual(new Set(await ids({kind:'tax'})),new Set([legacy.id,tax.id]));
 assert.deepEqual(await ids({kind:'tax',accountCode:'6014',q:'TAX-CLOSE'}),[tax.id]);
 assert.deepEqual(await ids({sortBy:'debit',sortDir:'asc',offset:1,limit:2}),[tax.id,b.id]);
 assert.deepEqual(await ids({sortBy:'date',sortDir:'asc',offset:1,limit:2}),[b.id,tax.id]);
 // More than the old 200-row cap remains reachable without loading everything.
 await f.sql.query("insert into vouchers(id,entry_no,voucher_date,voucher_type,ref_no,source_type) select 'page-'||n,1000+n,'2026-03-01','JOURNAL','PAGED','Manual' from generate_series(1,205) n");
 assert.equal((await ids({q:'PAGED',offset:200,limit:51})).length,5);
 assert.deepEqual(await ids({q:'PAGED',offset:205,limit:51}),[]);
});

test('Admin journal grant defaults on, is administrator-only (Community Edition), survives schema repair and denies server edits/deletes when off',async t=>{
 const f=await fixture(t),ledger=ledgerFor(f),api=f.load('src/lib/server/locked-edit.ts');
 const permission=f.load('src/lib/locked-edit.ts');
 assert.equal(permission.canManageAdminJournals('ADMIN'),true);
 assert.equal(permission.canManageAdminJournals('SUPERADMIN',{admin_journal_edit_enabled:false}),true);
 for(const role of ['ACCOUNTANT','SALES','VIEWER'])assert.equal(permission.canManageAdminJournals(role,{admin_journal_edit_enabled:true}),false);
 const entry=await f.journal.postJournalEntry(f.sql,{date:'2026-01-01',sourceType:'Manual',lines:editLines});
 assert.equal((await ledger.getJournal({data:{id:entry.id}})).editable,true);
 for(const role of ['ACCOUNTANT','VIEWER']){f.setUser(role);await assert.rejects(api.setAdminLockedEdit({data:{enabled:false,scope:'journals'}}),/Only the administrator|permission/i);}
 f.setUser('SUPERADMIN');await api.setAdminLockedEdit({data:{enabled:false,scope:'journals'}});
 await f.sql.query("alter table settings add column if not exists admin_journal_edit_enabled boolean default true");
 assert.equal((await f.sql.query("select admin_journal_edit_enabled as enabled from settings where id='company'"))[0].enabled,false);
 f.setUser('ADMIN');
 assert.equal((await ledger.getJournal({data:{id:entry.id}})).editable,false);
 assert.equal((await ledger.getJournal({data:{id:entry.id}})).deletable,false);
 assert.equal((await ledger.listJournals({data:{q:String(entry.entryNo)}}))[0].editable,false);
 await assert.rejects(ledger.saveJournal({data:{id:entry.id,date:'2026-01-02',lines:editLines}}),/not enabled/);
 await assert.rejects(ledger.deleteJournal({data:{id:entry.id,hiSecPin:'4821'}}),/not enabled/);
 assert.equal((await f.sql.query('select reversed_by from vouchers where id=$1',[entry.id]))[0].reversed_by,null);
 f.setUser('SUPERADMIN');assert.equal((await ledger.getJournal({data:{id:entry.id}})).editable,true);
 f.failAudit(true);await assert.rejects(api.setAdminLockedEdit({data:{enabled:true,scope:'journals'}}),/audit unavailable/);
 assert.equal((await f.sql.query("select admin_journal_edit_enabled as enabled from settings where id='company'"))[0].enabled,false);
 f.failAudit(false);await api.setAdminLockedEdit({data:{enabled:true,scope:'journals'}});
 f.setUser('ADMIN');await ledger.deleteJournal({data:{id:entry.id,hiSecPin:'4821'}});
 assert.ok((await f.sql.query('select reversed_by from vouchers where id=$1',[entry.id]))[0].reversed_by);
});
