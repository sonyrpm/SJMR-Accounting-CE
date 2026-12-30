import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require=createRequire(import.meta.url);
import { chromium } from 'playwright';

const root=path.resolve(import.meta.dirname,'..');

test('real journal editor renders ten compact rows, resize/maximize, jobs and cheque details on desktop and Android widths', { skip: BROWSER_SKIP,timeout:60000}, async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-jv-browser-'));
  const mocks={
    '@tanstack/react-router':`export const createFileRoute=()=>c=>({...c,useSearch:()=>({})});`,
    '@tanstack/react-query':`export const useQuery=()=>({data:[],refetch(){}});export const useQueryClient=()=>({invalidateQueries:async()=>{}});`,
    '@/lib/use-app':`const settings={currency:'AED',company_name:'Test Company',module_flags:'{"jobs":true}',job_work_enabled:true};export const useApp=()=>({can:()=>true,staff:{role:'ADMIN'},settings});`,
    '@/lib/server/ledger':`const accounts=[{code:'11005',name:'Rent Expense',balance:50},{code:'1001',name:'Bank',balance:3000},{code:'2000',name:'Accounts Receivable'},{code:'5000',name:'Accounts Payable'},{code:'1005',name:'P.D.C Receivable'},{code:'6003',name:'P.D.C Payable'}];export const listAccounts=async()=>accounts;export const listJournalParties=async()=>({customers:[{id:'c',code:'C1',name:'Buyer'}],suppliers:[]});export const saveJournal=async()=>({id:'posted'});export const getJournal=async()=>({});export const listBehalfUsers=async()=>[];export const listJournals=async()=>[];export const deleteJournal=async()=>{};`,
    '@/lib/server/jobs':`export const listJobs=async()=>({jobs:[{id:'j',jobNo:'JOB-1',name:'Office project',status:'Active'}]});`,
    '@/lib/jv-prefill':`let used=false;export function takeJvPrefill(){if(used)return null;used=true;return {date:'2026-10-24',narration:'Office expenses — one voucher',refNo:'MULTI-10',lines:Array.from({length:10},(_,i)=>({code:i%2?'1001':'11005',debit:i%2?0:100,credit:i%2?100:0,narration:'October allocation '+(i+1)}))};}`,
    '@/lib/doc-refresh-client':`export const storeCommittedDetail=async()=>{};`,
    '@/lib/confirm-transaction':`export const confirmTransactionSave=async()=>false;`,
    '@/lib/hi-sec':`export const confirmHiSecDelete=async()=>null;`,
    '@/lib/print-preview':`export const openPrintPreview=()=>{};`,
    '@/components/next-doc-hint':`import React from 'react';export const NextDocHint=()=>React.createElement('p',null,'Next journal: JV-0002 · final number assigned on post');`,
    '@/lib/ui-prefs':`export const childSearchFlag=()=>undefined;export const isChildWindow=()=>false;`,
    '@/lib/doc-window':`export const closeCurrentSurface=async()=>{};export const openAppPath=async()=>'';`,
    '@/components/data-list':`export const SortTh=()=>null;export const useListSort=()=>({});`,
    '@/components/on-behalf-dialog':`export const OnBehalfDialog=()=>null;`,
  };
  try {
    const {rolldown}=await import(pathToFileURL(require.resolve('rolldown')).href);
    const entry=path.join(tmp,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import {createRoot} from 'react-dom/client';import {Route} from ${JSON.stringify(path.join(root,'src/routes/_authed/journals.tsx'))};createRoot(document.getElementById('app')).render(React.createElement(Route.component));`);
    const bundle=await rolldown({input:entry,platform:'browser',cwd:root,transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'fixture-boundaries',resolveId(source){if(source in mocks)return '\0fixture:'+source;if(source.startsWith('@/')){const file=path.join(root,'src',source.slice(2));return fs.existsSync(file+'.tsx')?file+'.tsx':file+'.ts';}if(['react','react-dom/client','react/jsx-runtime'].includes(source))return require.resolve(source);return null;},load(id){if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];}}]});
    const bundled=await bundle.generate({format:'iife'});await bundle.close();

    const {compile}=await import(pathToFileURL(require.resolve('@tailwindcss/node')).href);
    const {Scanner}=require('@tailwindcss/oxide');
    const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:root,onDependency(){}});
    const scanner=new Scanner({sources:[{base:path.join(root,'src'),pattern:'**/*.{ts,tsx}',negated:false}]});
    const css=compiler.build(scanner.scan());

    const browser=await chromium.launch({headless:true});
    try {
      for(const size of [{width:1366,height:900},{width:800,height:650},{width:390,height:844}]) {
        const page=await browser.newPage({viewport:size,hasTouch:size.width===390,isMobile:size.width===390});
        const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Journal browser error:',e.message);});await page.route('**/*',r=>r.abort());
        await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><div id="app"></div>`);await page.addScriptTag({content:bundled.output[0].code});
        await page.locator('[data-journal-line]').nth(9).waitFor();
        assert.equal(await page.locator('[data-journal-line]').count(),10);
        const post=page.getByRole('button',{name:'Post journal',exact:true});assert.equal(await post.isEnabled(),true);
        const footer=await post.boundingBox();assert.ok(footer.y>=0&&footer.y+footer.height<=size.height,`Post visible at ${size.width}`);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`No page overflow at ${size.width}`);
        await page.getByLabel('Debit line 1',{exact:true}).fill('99');assert.equal(await post.isEnabled(),false);await page.getByLabel('Debit line 1',{exact:true}).fill('100');assert.equal(await post.isEnabled(),true);
        await page.getByRole('button',{name:'Add line',exact:true}).click();assert.equal(await page.locator('[data-journal-line]').count(),11);
        await page.getByRole('button',{name:'Show job column',exact:true}).click();await page.getByRole('button',{name:'Hide job column',exact:true}).waitFor();assert.deepEqual(errors,[]);await page.locator('.sjmr-jv-lines select').nth(10).waitFor();assert.equal(await page.locator('.sjmr-jv-lines select').count(),11);
        await page.getByRole('button',{name:'Hide job column',exact:true}).click();
        const row=page.locator('[data-journal-line]').first();const ledger=row.locator('input').first();await ledger.fill('1005');await page.getByRole('option').filter({hasText:'P.D.C Receivable'}).click();
        await page.getByRole('button',{name:'Cheque details for line 1',exact:true}).click();await page.getByLabel('Cheque Number',{exact:true}).fill('CH-10');await page.getByLabel('Cheque Date',{exact:true}).fill('2026-11-01');await page.getByRole('button',{name:'Done',exact:true}).click();
        await page.getByRole('button',{name:'Cheque details for line 1',exact:true}).click();assert.equal(await page.getByLabel('Cheque Number',{exact:true}).inputValue(),'CH-10');await page.getByRole('button',{name:'Done',exact:true}).click();
        if(size.width===1366){const panel=page.locator('.sjmr-jv-window');assert.equal(await panel.evaluate(el=>getComputedStyle(el).resize),'both');await page.getByRole('button',{name:'Maximize journal window',exact:true}).click();assert.ok((await panel.boundingBox()).width>1300);await page.getByRole('button',{name:'Restore journal window',exact:true}).click();assert.ok((await panel.boundingBox()).width<=1100);}
        const shots=path.join(root,'screenshots','journal-editor');fs.mkdirSync(shots,{recursive:true});await page.screenshot({path:path.join(shots,`journal-${size.width}.png`)});
        assert.deepEqual(errors,[]);await page.close();
      }
    } finally {await browser.close();}
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
