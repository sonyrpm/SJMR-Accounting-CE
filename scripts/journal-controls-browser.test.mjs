import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { rolldown } from 'rolldown';
const root=path.resolve(import.meta.dirname,'..'),require=createRequire(import.meta.url);

test('real journal controls combine account/type/search filters, sort, clear and page on desktop and phone',{ skip: BROWSER_SKIP }, async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-journal-ui-'));let browser;
 try{
  const source=fs.readFileSync(path.join(root,'src/routes/_authed/journals.tsx'),'utf8');
  const mocks={};
  for(const m of source.matchAll(/import\s+\{([^}]+)\}\s+from\s+["'](@\/[^"']+)["'];/g)){
   mocks[m[2]]=m[1].split(',').map(s=>s.trim()).filter(s=>s&&!s.startsWith('type ')).map(s=>`export const ${s.split(/\s+as\s+/).pop()}=()=>null;`).join('\n');
  }
  delete mocks['@/components/data-list'];delete mocks['@/components/search-select'];delete mocks['@/components/list-column-resize'];
  mocks['@tanstack/react-router']=`export const createFileRoute=()=>config=>({useSearch:()=>({}),options:config});`;
  mocks['@/lib/use-paused']=`export const usePausedValue=v=>v;`;
  mocks['@/lib/use-app']=`export const useApp=()=>({can:()=>true,settings:{currency:'AED'},staff:{role:'ADMIN'}});`;
  mocks['@/lib/utils']=`export const cn=(...values)=>values.filter(Boolean).join(' ');export const formatCurrency=n=>String(n);export const formatDate=s=>s;export const localTodayISO=()=> '2026-11-20';`;
  mocks['@/lib/shortcuts']+=`export const focusNextControl=()=>{};`;
  mocks['@/lib/money']=`export const money=n=>n;`;
  delete mocks['@/components/ui'];
  mocks['@/lib/server/ledger']=`export const listJournals=async({data})=>{window.journalCalls.push(data);return Array.from({length:data.offset===0?51:1},(_,i)=>({id:'j'+(data.offset+i),entryNo:data.offset+i+1,date:'2026-01-31',type:'JOURNAL',refNo:'TEST',narration:'Test',createdBy:'Admin',debit:10,credit:10,editable:true,deletable:true}));};export const listAccounts=async()=>[{code:'6017',name:'Tax payable'},{code:'1001',name:'Bank'}];export const listJournalParties=async()=>({customers:[],suppliers:[]});export const getJournal=async()=>({});export const deleteJournal=async()=>({});export const saveJournal=async()=>({});export const listBehalfUsers=async()=>[];`;
  mocks['@/components/job-picker']=`export const useJobChoices=()=>({items:[]});`;
  const entry=path.join(dir,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{Route}from ${JSON.stringify(path.join(root,'src/routes/_authed/journals.tsx'))};window.journalCalls=[];const Page=Route.options.component;createRoot(document.getElementById('app')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><Page/></QueryClientProvider>);`);
  const bundle=await rolldown({input:entry,platform:'browser',cwd:root,transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'journal-fixtures',resolveId(s){if(s in mocks)return '\0fixture:'+s;if(s.startsWith('@/')){const p=path.join(root,'src',s.slice(2));return fs.existsSync(p+'.tsx')?p+'.tsx':p+'.ts';}if(['react','react-dom/client','react/jsx-runtime','@tanstack/react-query'].includes(s))return require.resolve(s);},load(id){if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];}}]});
  const output=await bundle.generate({format:'iife'});await bundle.close();browser=await chromium.launch({headless:true});
  for(const width of [1366,390]){
   const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.setContent('<div id="app"></div>');await page.addScriptTag({content:output.output[0].code});
   await page.getByText('Showing 1–50 · more available',{exact:true}).waitFor();await page.getByRole('button',{name:'Next',exact:true}).click();await page.getByText('Showing 51–51',{exact:true}).waitFor();
   await page.locator('select:has(option[value=tax])').selectOption('tax');await page.waitForFunction(()=>window.journalCalls.at(-1)?.kind==='tax'&&window.journalCalls.at(-1)?.offset===0);
   const account=page.getByPlaceholder('All accounts — search code or name');await account.fill('6017');await page.getByRole('option',{name:/6017.*Tax payable/}).click();
   await page.getByPlaceholder('JV no, account no/name, party, reference, amount…').fill('1001 Acme');
   await page.waitForFunction(()=>{const c=window.journalCalls.at(-1);return c.accountCode==='6017'&&c.q==='1001 Acme'&&c.kind==='tax';});
   await page.locator('select:has(option[value=debit])').selectOption('debit');await page.waitForFunction(()=>window.journalCalls.at(-1)?.sortBy==='debit'&&window.journalCalls.at(-1)?.sortDir==='asc');
   await page.getByRole('button',{name:'Reverse journal sort direction'}).click();await page.waitForFunction(()=>window.journalCalls.at(-1)?.sortDir==='desc');
   await page.getByRole('button',{name:'Clear filters'}).click();await page.waitForFunction(()=>{const c=window.journalCalls.at(-1);return !c.q&&!c.accountCode&&c.kind==='all'&&!c.sortBy&&c.offset===0;});
   assert.deepEqual(errors,[]);await page.close();
  }
 }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
