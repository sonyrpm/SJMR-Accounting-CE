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
      if(name.startsWith("@noble/")||/backup-codec/.test(name))return {};
      if(/year-end-validate/.test(name))return {assertYearEndBackup(){}};
      if(["@/lib/local-db","@/lib/auth/client","@/lib/multiplayer/p2p"].includes(name))return {};
      if(name==="tailwind-merge")return {twMerge:(...x)=>x.filter(Boolean).join(" ")};
      let f=name.startsWith("@/")?path.join(root,"src",name.slice(2)):name.startsWith(".")?path.resolve(path.dirname(file),name):null;
      if(!f)throw Error("Unexpected dependency "+name);
      if(!path.extname(f))f+=".ts";
      return load(f);
    };
    try{vm.runInNewContext(source,{module:mod,exports:mod.exports,require,console,Intl,Date,crypto:{randomUUID},setTimeout,clearTimeout,URL},{filename:file});}catch(err){if(err&&err.name==="SyntaxError")err.message+=` (${file})`;throw err;}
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
    "./helpers":{withDocSave:async(key,fn)=>fn(),getSettings:async()=>({...((await sql.query("select admin_locked_edit_enabled, admin_journal_edit_enabled, company_name, vat_trn, currency from settings where id='company'"))[0]||{})})},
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
  const dashboardAll=async()=>{await dashboardStatus();return dashboard.getDashboardVatQuarters();};
  const dashboardStatus=async()=>{
    await sql.query("insert into dashboard_preferences(id,value) values ('vat-periods',$1) on conflict(id) do update set value=excluded.value",[JSON.stringify({auto:false,currentFrom:"2026-07-01",currentTo:"2026-09-30",previousFrom:period.from,previousTo:period.to})]);
    user="ADMIN";return (await dashboard.getDashboardVatQuarters()).previous;
  };
  return {sql,journal,call,docs,period,submission,sums,status,dashboardStatus,dashboardAll,dashboard,load,overrides,setRegime:v=>{regime=v;},failAudit:v=>{failAudit=v;}};
}

test("submission transfers real VAT201 totals to the resolved FTA account, preserves return totals and balances the trial balance",async t=>{
  const f=await fixture(t);await f.docs();
  const w=await f.call("getTaxReturnWorkspace");assert.equal(w.defaultAuthority,"6017");
  const p=await f.call("previewTaxReturnSubmission",f.period);assert.equal(p.report.a5,500);assert.equal(p.report.a6,200);assert.equal(p.report.a7,300);assert.equal(p.blockers.length,0);
  const data=await f.submission(),r=await f.call("postTaxReturnSubmission",data);
  const card=await f.dashboardStatus();assert.equal(card.amount,0);assert.equal(card.posting.status,"Submitted · Unpaid");assert.equal(card.posting.due,300);
  await assert.rejects(f.dashboard.markDashboardVatSubmitted({data:{periodKey:"2026-04-01_2026-06-30",confirmed:true,reopen:true}}),/posted VAT submission journal/);
  const lines=await f.sql.query("select account_code,debit,credit from voucher_lines where voucher_id=$1 order by account_code",[r.journalId]);
  assert.deepEqual(lines.map(l=>[l.account_code,l.debit,l.credit]),[["2010",0,200],["6014",500,0],["6017",0,300]]);
  assert.equal((await f.call("previewTaxReturnSubmission",f.period)).report.a7,300);
  assert.equal((await f.sql.query("select net_amount from dashboard_vat_submissions"))[0].net_amount,300);
  for(const v of await f.sums())assert.equal(v.dr,v.cr);
  const retry=await f.call("postTaxReturnSubmission",data);assert.equal(retry.journalId,r.journalId);assert.equal(retry.alreadyPosted,true);
  await assert.rejects(f.call("postTaxReturnSubmission",{...data,requestId:randomUUID()}),/overlap/);
  const overlap={...f.period,from:"2026-06-01",to:"2026-07-31",date:"2026-08-01"};assert.ok((await f.call("previewTaxReturnSubmission",overlap)).blockers.some(b=>b.includes("overlap")));
});

test("partial and final cash/bank payments reconcile FTA, reject overpayment and duplicate references, and retry once",async t=>{
  const f=await fixture(t);await f.docs();const s=await f.call("postTaxReturnSubmission",await f.submission());
  const pay={requestId:randomUUID(),settlementId:s.id,date:"2026-07-10",amount:100,accountCode:"1001",reference:"GIBAN-1",confirmed:true};
  const p=await f.call("postTaxReturnPayment",pay);assert.equal((await f.call("postTaxReturnPayment",pay)).journalId,p.journalId);
  assert.equal((await f.dashboardStatus()).posting.status,"Partly paid");assert.equal((await f.status()).due,200);
  await assert.rejects(f.call("postTaxReturnPayment",{...pay,requestId:randomUUID()}),/reference/);
  await assert.rejects(f.call("postTaxReturnPayment",{...pay,requestId:randomUUID(),reference:"GIBAN-2",amount:201}),/exceeds/);
  await assert.rejects(f.call("postTaxReturnPayment",{...pay,requestId:randomUUID(),reference:"GIBAN-2",accountCode:"11001"}),/cash or bank/);
  await f.call("postTaxReturnPayment",{...pay,requestId:randomUUID(),reference:"CASH-2",amount:200,accountCode:"1002"});
  const w=await f.call("getTaxReturnWorkspace");assert.equal(w.balances.find(r=>r.code==="6017").amount,0);assert.equal(w.settlements[0].paid,300);assert.equal(w.payments.length,2);
  // Fix 913: paid in full: both cards hold the next pair, the finished period is named under it
  const all=await f.dashboardAll();assert.equal(all.previous.key,"2026-07-01_2026-09-30");assert.equal(all.previous.posting,null);assert.equal(all.current.key,"2026-10-01_2026-12-31");
  const card=all.finished;assert.equal(card.key,`${f.period.from}_${f.period.to}`);assert.equal(card.posting.status,"Paid");assert.equal(card.posting.due,0);assert.equal(card.posting.paid,300);
  await assert.rejects(f.call("postTaxReturnPayment",{...pay,requestId:randomUUID(),reference:"GIBAN-3",amount:1}),/exceeds/);
  for(const v of await f.sums())assert.equal(v.dr,v.cr);
});

test("refund balances post in the other direction and nil returns never create zero journals",async t=>{
  const f=await fixture(t);await f.docs(100,250);const s=await f.call("postTaxReturnSubmission",await f.submission());
  const refund=await f.dashboardAll();assert.equal(refund.finished.posting.status,"VAT credit");assert.equal(refund.previous.key,"2026-07-01_2026-09-30"); // Fix 913: nothing to pay = finished
  assert.equal((await f.call("getTaxReturnWorkspace")).balances.find(r=>r.code==="6017").amount,-150);
  await assert.rejects(f.call("postTaxReturnPayment",{requestId:randomUUID(),settlementId:s.id,date:"2026-07-10",amount:1,accountCode:"1001",reference:"NO",confirmed:true}),/exceeds/);
  const p={from:"2026-01-01",to:"2026-03-31",date:"2026-04-01",authorityCode:"6017"};const preview=await f.call("previewTaxReturnSubmission",p);
  const nil=await f.call("postTaxReturnSubmission",{...p,requestId:randomUUID(),reference:"NIL",snapshot:preview.snapshot,confirmed:true,noPriorJournal:true});assert.equal(nil.journalId,"");
  assert.equal((await f.sql.query("select count(*)::int as n from vouchers where source_type='TaxReturnSettlement'"))[0].n,1);
});

test("report review and ledger differences warn; stale previews, bad dates and wrong accounts still block",async t=>{
  const f=await fixture(t);await f.docs();const data=await f.submission();
  await f.sql.query("update invoices set place_of_supply_id=null,place_of_supply_name=null");
  assert.ok((await f.call("previewTaxReturnSubmission",f.period)).warnings.some(w=>w.includes("review")));
  await assert.rejects(f.call("postTaxReturnSubmission",data),/changed/);
  await f.sql.query("update invoices set place_of_supply_id='DXB',place_of_supply_name='Dubai',vat_amount=501");
  assert.ok((await f.call("previewTaxReturnSubmission",f.period)).warnings.some(w=>w.includes("reconcile")));
  await assert.rejects(f.call("postTaxReturnSubmission",data),/changed/);
  await f.sql.query("update invoices set vat_amount=500,invoice_no='INV-EDITED'");
  await assert.rejects(f.call("postTaxReturnSubmission",data),/changed/);
  await assert.rejects(f.call("previewTaxReturnSubmission",{...f.period,from:"2026-02-30"}),/valid/);
  await assert.rejects(f.call("previewTaxReturnSubmission",{...f.period,authorityCode:"6014"}),/separate/);
  assert.equal((await f.call("previewTaxReturnSubmission",{...f.period,date:"2020-06-01"})).blockers.length,0);
  assert.ok((await f.call("previewTaxReturnSubmission",{...f.period,date:"2099-06-01"})).blockers.length);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_settlements"))[0].n,0);
});

test("authorization and company regime protect both reads and writes; failed audit rolls the whole journal back",async t=>{
  const f=await fixture(t);await f.docs();const data=await f.submission();
  for(const role of ["SALES","VIEWER"])await assert.rejects(f.call("postTaxReturnSubmission",data,role),/Permission/);
  await f.call("getTaxReturnWorkspace",undefined,"SUPERADMIN");
  f.setRegime("IN");await assert.rejects(f.call("postTaxReturnSubmission",data),/UAE/);await assert.rejects(f.call("getTaxReturnWorkspace"),/UAE/);f.setRegime("AE");
  f.failAudit(true);await assert.rejects(f.call("postTaxReturnSubmission",data),/audit/);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_settlements"))[0].n,0);
  assert.equal((await f.sql.query("select count(*)::int as n from vouchers where source_type='TaxReturnSettlement'"))[0].n,0);
  f.failAudit(false);const s=await f.call("postTaxReturnSubmission",data);f.failAudit(true);
  await assert.rejects(f.call("postTaxReturnPayment",{requestId:randomUUID(),settlementId:s.id,date:"2026-07-10",amount:100,accountCode:"1001",reference:"ROLLBACK",confirmed:true}),/audit/);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_payments"))[0].n,0);
  assert.equal((await f.call("getTaxReturnWorkspace")).balances.find(r=>r.code==="6017").amount,300);
});

test("real backup/restore preserves submission and payment links; Clear Transactions removes both before vouchers and keeps accounts",async t=>{
  const f=await fixture(t);await f.docs();const s=await f.call("postTaxReturnSubmission",await f.submission());
  const p=await f.call("postTaxReturnPayment",{requestId:randomUUID(),settlementId:s.id,date:"2026-07-10",amount:100,accountCode:"1001",reference:"BACKUP-PAY",confirmed:true});
  const adjustment=await f.call("postTaxReturnAdjustment",{requestId:randomUUID(),settlementId:s.id,kind:"FINE",date:"2026-07-09",amount:10,accountCode:"11001",reference:"BACKUP-FINE",reason:"Verified assessment in backup test",verified:true});
  const plan=f.load("src/lib/data-class.ts");
  // Unrelated module tables are empty fixtures. The real accounts, vouchers,
  // return tables, references and foreign keys are exported and restored below.
  for(const name of plan.BACKUP_TABLES)await f.sql.query(`create table if not exists ${name} (id text primary key)`);
  f.overrides["../../desktop/feature-schema.mjs"]={ensureFeatureTables:async()=>{}};
  f.overrides["@/lib/local-db"]={};
  f.overrides["@/lib/tax/profile"]={readCompanyProfile:async()=>({countryCode:"AE",regime:"AE"}),profileFromSettings:()=>({countryCode:"AE",regime:"AE"})};
  const backup=f.load("src/lib/local-backup.ts");
  const file=await backup.exportBooksFrom(f.sql);
  assert.equal(file.tables.tax_return_settlements[0].journal_id,s.journalId);
  assert.equal(file.tables.tax_return_payments[0].journal_id,p.journalId);
  assert.equal(file.tables.tax_return_adjustments[0].journal_id,adjustment.journalId);
  await backup.restoreBooksTables(f.sql,file,{expect:{code:"AE",regime:"AE"}});
  assert.equal((await f.status()).paid,100);assert.equal((await f.status()).due,210);
  const clear=plan.clearPlan(plan.BACKUP_TABLES);assert.equal(clear.unknown.length,0);
  assert.ok(clear.deleteOrder.indexOf("tax_return_payments")<clear.deleteOrder.indexOf("tax_return_settlements"));
  assert.ok(clear.deleteOrder.indexOf("tax_return_settlements")<clear.deleteOrder.indexOf("vouchers"));
  await backup.deleteTablesIfPresent(f.sql,clear.deleteOrder);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_settlements"))[0].n,0);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_payments"))[0].n,0);
  assert.equal((await f.sql.query("select count(*)::int as n from tax_return_adjustments"))[0].n,0);
  assert.ok((await f.sql.query("select count(*)::int as n from accounts"))[0].n>0);
});

test("historical entry 209 links the filed 84.63 without duplicating the current 84.64 draft",async t=>{
 const f=await fixture(t);await f.docs(419.44,334.80);
 const legacy=await f.journal.postJournalEntry(f.sql,{date:'2026-10-02',sourceType:'Manual',refNo:'VAT-209',lines:[{code:'6014',debit:419.43},{code:'2010',credit:334.80},{code:'6017',credit:84.63}]});
 const history=await f.call('scanTaxReturnHistory',{authorityCode:'6017'});assert.equal(history.rows.length,1);
 assert.equal((await f.call('previewTaxReturnSubmission',f.period)).blockers.length,0,'history review is optional');
 const before=(await f.sql.query('select count(*)::int as n from vouchers'))[0].n;
 const link={voucherId:legacy.id,authorityCode:'6017',kind:'submission',from:f.period.from,to:f.period.to,filedNet:84.63,reference:'EmaraTax-filed-209',confirmed:true};
 await assert.rejects(f.call('linkTaxReturnHistory',link,'ACCOUNTANT'),/Only Admin/);
 await f.call('linkTaxReturnHistory',link);
 assert.equal((await f.sql.query('select count(*)::int as n from vouchers'))[0].n,before);
 const status=await f.status();assert.equal(status.filedNet,84.63);assert.equal(status.net,84.63);assert.equal(status.comparisonNet,84.64);assert.equal(status.due,84.63);
 assert.equal((await f.dashboardStatus()).changedAfterSubmission,false);
 await assert.rejects(f.call('linkTaxReturnHistory',link),/already linked/);
 await assert.rejects(f.call('postTaxReturnAdjustment',{requestId:randomUUID(),settlementId:status.id,kind:'ROUNDING',date:'2020-01-01',amount:-.01,accountCode:'11001',reference:'NO-WRITEOFF',reason:'Current report differs but original FTA agrees',verified:true}),/report-only difference/);
 const paid=await f.journal.postJournalEntry(f.sql,{date:'2026-10-03',sourceType:'Manual',refNo:'FTA-BANK',lines:[{code:'6017',debit:84.63},{code:'1001',credit:84.63}]});
 const n=(await f.sql.query('select count(*)::int as n from vouchers'))[0].n;
 await f.call('linkTaxReturnHistory',{voucherId:paid.id,authorityCode:'6017',kind:'payment',settlementId:status.id,reference:'ACTUAL-BANK-REFERENCE',confirmed:true});
 assert.equal((await f.sql.query('select count(*)::int as n from vouchers'))[0].n,n);assert.equal((await f.status()).status,'Paid');
});

test("documented one-fils book reconciliation and assessed fines post separately from VAT201",async t=>{
 const f=await fixture(t);await f.docs(419.44,334.80);
 const s=await f.call('postTaxReturnSubmission',await f.submission({filedNet:84.63,date:'2020-01-01'}));
 const data={requestId:randomUUID(),settlementId:s.id,kind:'ROUNDING',date:'2020-01-02',amount:-.01,accountCode:'11001',reference:'PRECISION-RECON',reason:'Verified filed return and historical precision reconciliation',verified:true};
 await assert.rejects(f.call('postTaxReturnAdjustment',data,'ACCOUNTANT'),/Only Admin/);
 await assert.rejects(f.call('postTaxReturnAdjustment',{...data,verified:false}),/verified/);
 await assert.rejects(f.call('postTaxReturnAdjustment',{...data,amount:-.02}),/documented rounding/);
 const a=await f.call('postTaxReturnAdjustment',data,'SUPERADMIN');
 assert.equal((await f.call('postTaxReturnAdjustment',data)).journalId,a.journalId);
 assert.equal((await f.status()).due,84.63);
 const records=f.load('src/lib/tax-return-records.ts');
 await assert.rejects(records.correctTaxJournal(f.sql,{role:'ADMIN',user_id:'ADMIN'},{id:a.journalId,date:'2020-01-02',refNo:'BAD-ROUNDING-EDIT',lines:[{code:'6017',debit:.02,credit:0},{code:'11001',debit:0,credit:.02}]}),/Rounding must equal/);
 const l=await f.sql.query('select account_code,debit,credit from voucher_lines where voucher_id=$1 order by account_code',[a.journalId]);
 assert.deepEqual(l.map(x=>[x.account_code,x.debit,x.credit]),[['11001',0,.01],['6017',.01,0]]);
 const fine=await f.call('postTaxReturnAdjustment',{...data,requestId:randomUUID(),kind:'FINE',amount:10,reference:'ASSESSMENT-10'});
 assert.equal((await f.status()).due,94.63);
 assert.equal((await f.call('previewTaxReturnSubmission',f.period)).report.a7,84.64);
 await assert.rejects(f.call('postTaxReturnAdjustment',{...data,requestId:randomUUID(),kind:'FINE',amount:10,reference:'ASSESSMENT-10'}),/already recorded/);
 await f.call('postTaxReturnPayment',{requestId:randomUUID(),settlementId:s.id,date:'2019-12-31',amount:94.63,accountCode:'1001',reference:'HISTORICAL-PAYMENT',confirmed:true});
 assert.equal((await f.status()).status,'Paid');
 const plan=f.load('src/lib/data-class.ts');assert.ok(plan.BACKUP_TABLES.includes('tax_return_adjustments'));
 assert.ok(plan.clearPlan(plan.BACKUP_TABLES).deleteOrder.indexOf('tax_return_adjustments')<plan.clearPlan(plan.BACKUP_TABLES).deleteOrder.indexOf('tax_return_settlements'));
 for(const v of await f.sums())assert.ok(Math.abs(v.dr-v.cr)<1e-8);
 assert.ok(fine.journalId);
});

test("General Journal corrections restrict roles, retain reversals and refresh linked due/status",async t=>{
 const f=await fixture(t);await f.docs();const s=await f.call('postTaxReturnSubmission',await f.submission());
 const records=f.load('src/lib/tax-return-records.ts');
 f.overrides['@/lib/server/hi-sec']={requireHiSec:async(sql,id,pin)=>{if(id!=='SUPERADMIN'&&pin!=='4821')throw Error('Hi-Sec required');}};
 f.overrides['@/lib/server/pdc']={capturePdcFromManualJournal:async()=>{}};
 f.overrides['./jobs']={assertOpenJobs:async()=>{},jobAccess:async()=>{}};
 const ledger=f.load('src/lib/server/ledger.ts');
 // The fixture's server-function auth context is selected through this real API call.
 const role=async r=>f.call('getTaxReturnWorkspace',undefined,r);
 const pay=await f.call('postTaxReturnPayment',{requestId:randomUUID(),settlementId:s.id,date:'2026-07-10',amount:100,accountCode:'1001',reference:'PAY-EDIT',confirmed:true});
 const edit={id:pay.journalId,date:'2018-01-01',refNo:'PAY-CORRECTED',lines:[{code:'6017',debit:150,credit:0},{code:'1001',debit:0,credit:150}]};
 await role('ACCOUNTANT');await assert.rejects(ledger.saveJournal({data:edit}),/not enabled/);await assert.rejects(ledger.deleteJournal({data:{id:pay.journalId,hiSecPin:'4821'}}),/cannot be deleted/);
 await f.sql.query("update settings set admin_journal_edit_enabled=false where id='company'");
 await role('ADMIN');await assert.rejects(ledger.saveJournal({data:edit}),/not enabled/);
 await f.sql.query("update settings set admin_journal_edit_enabled=true where id='company'");
 const replacement=await ledger.saveJournal({data:edit});
 assert.equal((await f.status()).paid,150);assert.equal((await f.status()).due,150);
 assert.equal((await f.sql.query('select reversed_by from vouchers where id=$1',[pay.journalId]))[0].reversed_by!=null,true);
 await assert.rejects(ledger.saveJournal({data:edit}),/changed|reversal/);
 await assert.rejects(ledger.deleteJournal({data:{id:s.journalId,hiSecPin:'4821'}}),/payment and adjustment/);
 // Fix 148: the Developer deletes a tax journal on behalf of a real user, and the tax-return record is voided together with it.
 await role('SUPERADMIN');await assert.rejects(ledger.deleteJournal({data:{id:replacement.id}}),/Choose the user/);
 await f.sql.query("insert into staff_users(id,user_id,name,role,permissions,is_active) values('bh','behalf-user','Behalf User','ACCOUNTANT','{}',true)");
 await ledger.deleteJournal({data:{id:replacement.id,behalf:{userId:'behalf-user'}}});
 assert.equal((await f.sql.query("select count(*)::int as n from tax_return_payments where journal_id=$1 and voided_at is not null",[replacement.id]))[0].n,1,'the payment record is voided with its journal');
 assert.equal((await f.status()).paid,0);
 const again=await f.dashboardAll();assert.equal(again.finished,null);assert.equal(again.previous.key,`${f.period.from}_${f.period.to}`); // Fix 913: the payment is gone, the period is back
 const invoice=(await f.sql.query("select id from vouchers where source_type='Invoice' limit 1"))[0];
 await role('ADMIN');
 await assert.rejects(ledger.saveJournal({data:{...edit,id:invoice.id}}),/locked/);
 assert.equal((await records.taxJournalIds(f.sql,[invoice.id,s.journalId])).has(invoice.id),false);
});

test("the screenshot's historical 84.63 closing does not block a new period's submission",async t=>{
 const f=await fixture(t);await f.docs(1630.88,1152.52);
 await f.sql.query("update invoices set invoice_date='2026-03-15'");
 await f.sql.query("update purchases set purchase_date='2026-03-16'");
 await f.sql.query("update vouchers set voucher_date='2026-03-15'");
 const legacy=await f.journal.postJournalEntry(f.sql,{date:'2026-02-01',sourceType:'Manual',refNo:'OLD-84.63',lines:[{code:'6014',debit:419.43},{code:'2010',credit:334.80},{code:'6017',credit:84.63}]});
 const period={from:'2026-02-01',to:'2026-04-30',date:'2026-05-17',authorityCode:'6017'};
 const p=await f.call('previewTaxReturnSubmission',period);
 assert.equal(p.outputGl,1211.45);assert.equal(p.inputGl,817.72);
 assert.equal(p.blockers.length,0);assert.ok(p.warnings.some(w=>w.includes('reconcile')));
 assert.equal(p.history.length,1);
 await assert.rejects(f.call('postTaxReturnSubmission',{...period,requestId:randomUUID(),reference:'NEW-FILED-RETURN',snapshot:p.snapshot,confirmed:true,filedNet:478.33}),/unlinked FTA closing/i);
 const posted=await f.call('postTaxReturnSubmission',{...period,requestId:randomUUID(),reference:'NEW-FILED-RETURN',snapshot:p.snapshot,confirmed:true,filedNet:478.33,historyReviewed:true,historyToken:p.historyToken,historyReason:'Entry OLD-84.63 settles the previous return'});
 const lines=await f.sql.query('select account_code,debit,credit from voucher_lines where voucher_id=$1 order by account_code',[posted.journalId]);
 assert.deepEqual(lines.map(l=>[l.account_code,l.debit,l.credit]),[['2010',0,1152.52],['6014',1630.88,0],['6017',0,478.36]]);
 assert.equal((await f.sql.query('select filed_net from tax_return_settlements'))[0].filed_net,478.33);
 assert.equal((await f.sql.query('select reversed_by from vouchers where id=$1',[legacy.id]))[0].reversed_by,null);
 for(const v of await f.sums())assert.ok(Math.abs(v.dr-v.cr)<1e-8);
});

test("historical closing is selectable and payable without linking or reposting its submission",async t=>{
 const f=await fixture(t);
 const legacy=await f.journal.postJournalEntry(f.sql,{date:'2026-02-01',sourceType:'Manual',refNo:'OLD-CLOSING',lines:[{code:'6014',debit:419.43},{code:'2010',credit:334.80},{code:'6017',credit:84.63}]});
 const history=await f.call('scanTaxReturnHistory',{authorityCode:'6017'});
 assert.equal(history.rows[0].isClosing,true);
 const data={requestId:randomUUID(),authorityCode:'6017',historicalJournalId:legacy.id,date:'2026-02-15',amount:84.63,accountCode:'1002',reference:'BANK-84.63',confirmed:true};
 const paid=await f.call('postTaxReturnPayment',data);
 assert.equal((await f.call('postTaxReturnPayment',data)).journalId,paid.journalId);
 const workspace=await f.call('getTaxReturnWorkspace');assert.equal(workspace.settlements.length,0);assert.equal(workspace.balances.find(b=>b.code==='6017').amount,0);
 assert.equal((await f.sql.query('select count(*)::int as n from vouchers'))[0].n,2);
 const lines=await f.sql.query('select account_code,debit,credit from voucher_lines where voucher_id=$1 order by account_code',[paid.journalId]);
 assert.deepEqual(lines.map(l=>[l.account_code,l.debit,l.credit]),[['1002',0,84.63],['6017',84.63,0]]);
 await assert.rejects(f.call('postTaxReturnPayment',{...data,requestId:randomUUID()}),/reference/);
 await assert.rejects(f.call('postTaxReturnPayment',{...data,amount:80}),/different payment/);
 for(const role of ['SALES','VIEWER'])await assert.rejects(f.call('postTaxReturnPayment',{...data,requestId:randomUUID(),reference:'DENIED'},role),/Permission/);
 const records=f.load('src/lib/tax-return-records.ts');assert.equal((await records.taxJournalIds(f.sql,[paid.journalId])).has(paid.journalId),true);
 const edit={id:paid.journalId,date:'2026-02-15',refNo:'CORRECTED',lines:[{code:'6017',debit:80,credit:0},{code:'1002',debit:0,credit:80}]};
 await assert.rejects(records.correctTaxJournal(f.sql,{role:'ACCOUNTANT',user_id:'ACCOUNTANT'},edit),/Only Admin/);
 const replacement=await records.correctTaxJournal(f.sql,{role:'ADMIN',user_id:'ADMIN'},edit);
 assert.equal((await f.sql.query('select voucher_type from vouchers where id=$1',[replacement.id]))[0].voucher_type,'PAYMENT');
 await records.correctTaxJournal(f.sql,{role:'SUPERADMIN',user_id:'SUPERADMIN'},{...edit,id:replacement.id},true);
 assert.equal((await f.call('getTaxReturnWorkspace')).balances.find(b=>b.code==='6017').amount,84.63);
});

test("direct cash/bank payment validates accounts, rolls back on audit failure and can later be linked",async t=>{
 const f=await fixture(t);await f.docs();const submitted=await f.call('postTaxReturnSubmission',await f.submission());
 const data={requestId:randomUUID(),authorityCode:'6017',date:'2026-07-10',amount:100,accountCode:'1001',reference:'DIRECT',confirmed:true};
 await assert.rejects(f.call('postTaxReturnPayment',{...data,accountCode:'11001'}),/cash or bank/);
 await assert.rejects(f.call('postTaxReturnPayment',{...data,authorityCode:'6014'}),/separate/);
 f.failAudit(true);await assert.rejects(f.call('postTaxReturnPayment',data),/audit/);f.failAudit(false);
 assert.equal((await f.call('getTaxReturnWorkspace')).balances.find(b=>b.code==='6017').amount,300);
 const paid=await f.call('postTaxReturnPayment',data);
 await assert.rejects(f.call('postTaxReturnPayment',{...data,requestId:randomUUID(),settlementId:submitted.id}),/reference/);
 await f.call('linkTaxReturnHistory',{voucherId:paid.journalId,authorityCode:'6017',kind:'payment',settlementId:submitted.id,reference:'DIRECT',confirmed:true});
 assert.equal((await f.status()).paid,100);assert.equal((await f.status()).due,200);
});

test("old three-decimal FTA journals reverse and edit exactly after switching to two decimals",async t=>{
 const f=await fixture(t);const m=f.load('src/lib/money.ts');m.setMoneyDecimals(3);
 const old=await f.journal.postJournalEntry(f.sql,{date:'2020-01-01',sourceType:'Manual',refNo:'OLD-3DP',lines:[{code:'6014',debit:419.435},{code:'2010',credit:334.8},{code:'6017',credit:84.635}]});m.setMoneyDecimals(2);
 const records=f.load('src/lib/tax-return-records.ts');
 const edit={id:old.id,date:'2019-01-01',refNo:'CORRECTED-DATE',lines:[{code:'6014',debit:419.435,credit:0},{code:'2010',debit:0,credit:334.8},{code:'6017',debit:0,credit:84.635}]};
 const result=await records.correctTaxJournal(f.sql,{role:'ADMIN',user_id:'ADMIN'},edit);
 const header=(await f.sql.query('select reversed_by from vouchers where id=$1',[old.id]))[0];
 const reversal=await f.sql.query('select debit,credit from voucher_lines where voucher_id=$1 order by debit desc,credit desc',[header.reversed_by]);
 assert.equal(reversal.reduce((n,l)=>n+l.debit,0),419.435);assert.equal(reversal.reduce((n,l)=>n+l.credit,0),419.435);
 assert.equal((await f.sql.query('select credit from voucher_lines where voucher_id=$1 and account_code=$2',[result.id,'6017']))[0].credit,84.635);
 assert.equal(m.moneyDecimals(),2);
});


test("UAE dashboard VAT works without a TRN and with another display currency; another regime remains refused", async t => {
  const f = await fixture(t);
  await f.docs();
  await f.sql.query("update settings set vat_trn='', currency='USD' where id='company'");
  const report = await f.load("src/lib/server/vat201.ts").vat201Report({ data: { from: f.period.from, to: f.period.to } });
  assert.equal(report.a7, 300);
  assert.match(report.rangeLabel, /registration number is not set/);
  assert.equal(report.company.currency, "AED", "VAT201 remains denominated in AED");
  const result = await f.dashboard.getDashboardVatQuarters();
  assert.equal(result.current.registrationMissing, true);
  assert.equal(result.previous.registrationMissing, true);
  assert.equal((await f.sql.query("select currency from settings"))[0].currency, "USD", "viewing never rewrites company settings");
  f.setRegime("IN");
  await assert.rejects(() => f.load("src/lib/server/vat201.ts").vat201Report({ data: f.period }), /UAE only/);
  await assert.rejects(() => f.dashboard.getDashboardVatQuarters(), /UAE only/);
});

test('Admin default-on journal grant allows tax deletion by reversal, but preserves return dependencies and disabled access',async t=>{
 const f=await fixture(t);await f.docs();const s=await f.call('postTaxReturnSubmission',await f.submission());
 f.overrides['@/lib/server/hi-sec']={requireHiSec:async()=>{}};
 f.overrides['@/lib/server/pdc']={capturePdcFromManualJournal:async()=>{}};
 f.overrides['./jobs']={assertOpenJobs:async()=>{},jobAccess:async()=>({active:false})};
 const ledger=f.load('src/lib/server/ledger.ts');
 const pay=await f.call('postTaxReturnPayment',{requestId:randomUUID(),settlementId:s.id,date:'2026-07-10',amount:100,accountCode:'1001',reference:'DELETE-CHECK',confirmed:true});
 assert.equal((await ledger.getJournal({data:{id:s.journalId}})).deletable,true);
 await assert.rejects(ledger.deleteJournal({data:{id:s.journalId}}),/payment and adjustment/);
 await f.sql.query("update settings set admin_journal_edit_enabled=false where id='company'");
 assert.equal((await ledger.getJournal({data:{id:pay.journalId}})).deletable,false);
 await assert.rejects(ledger.deleteJournal({data:{id:pay.journalId}}),/not enabled/);
 await f.sql.query("update settings set admin_journal_edit_enabled=true where id='company'");
 await ledger.deleteJournal({data:{id:pay.journalId}});
 assert.equal((await f.status()).paid,0);
 await ledger.deleteJournal({data:{id:s.journalId}});
 assert.equal((await f.sql.query('select count(*)::int n from tax_return_settlements where id=$1 and voided_at is not null',[s.id]))[0].n,1);
 for(const id of [s.journalId,pay.journalId])assert.ok((await f.sql.query('select reversed_by from vouchers where id=$1',[id]))[0].reversed_by);
 for(const v of await f.sums())assert.ok(Math.abs(v.dr-v.cr)<1e-8);
});
