import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
// Fix 801: in the main window Close opened the Journals form instead of closing; in its own window it closed without asking about unsaved lines. The Close (X) button of Expense Entry in its own window closed at once and never asked about unsaved lines (the Journals form asks first).
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');

test('expense entry: Close in its own window asks before dropping unsaved lines, and closes at once when there is nothing to lose',{ skip: BROWSER_SKIP,timeout:90000},async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-expense-close-'));
  const mocks={
    './petty-quick-bill':'export const PettyBills=()=>null;',
    '@/lib/server/masters':`export const saveSettings=async()=>{};`,
    '@tanstack/react-query':`import {useState} from 'react';export const useQuery=()=>{const [data,setData]=useState(window.fixture);return {data,isPending:false,refetch:async()=>{setData(window.fixture);}};};export const useQueryClient=()=>({invalidateQueries:async()=>{}});`,
    '@/lib/use-app':`export const useApp=()=>({can:()=>!window.denyExpense,staff:{role:'ADMIN'},settings:{currency:'AED'}});`,
    '@/lib/server/bill-scanning':`export const billScanningStatus=async()=>({allowed:true,enabled:true,configured:true,engine:3});export const scanBill=async()=>({text:'Supplier: Demo Trading\\nReceipt No: R-42\\nDate: 24/10/2026\\nTotal: 42.00'});`,
    '@/lib/server/expense-entry':`export const getExpenseEntry=async()=>window.fixture;export const saveExpenseDefault=async({data})=>{window.fixture={...window.fixture,defaultCashAccount:data.code};};export const saveExpense=async({data})=>{window.savedPayload=data;return{id:'saved-1',jvNo:'JV-0001'}};export const saveExpenseGroup=async({data})=>{window.groupPayload=data;window.fixture.groups.push({...data,id:'new-group'})};export const deleteExpenseGroup=async()=>{};export const deleteExpense=async({data})=>{window.deletedExpense=data;return{ok:true}};export const eraseReversedVoucher=async({data})=>{window.erasedVoucher=data;return{ok:true}};`,
    '@/lib/server/petty-cash':`const n=async()=>({});export const pettyLookup=n,pettyReceipt=n,pettyControl=n,pettyReview=n,createPettyAccount=n,deletePettyEntry=n,getPettyCash=n,getPettySheet=n,postPettyMonth=n,previewPettyPost=n,savePettyAccount=n,savePettyEntry=n,savePettyPerson=n,undoPettyPost=n;`,
    '@/lib/server/purchases':`export const deletePettyBill=async()=>({ok:true});`,
    '@/lib/coh-excel':`export const sendToCohExcel=async()=>({});`,
    '@/lib/report-export':`export const downloadExcel=async()=>{};export const printHtml=()=>{};`,
    './petty-share':'export const PettyShare=()=>null;',
    './petty-reports':'export const PettyReports=()=>null;',
    '@/lib/pdf-service':`export const saveReportPdf=async()=>({ok:true});`,
    '@/lib/resource-guard':`export const heavyJobBlocked=async()=>'';export const printSizeVerdict=()=>'';`,
    '@/components/job-picker':`export const useJobChoices=()=>({enabled:false,jobs:[]});export const JobSelect=()=>null;`,
    '@/components/next-doc-hint':`import React from 'react';export const NextDocHint=()=>React.createElement('p',null,'Assigned on save');`,
    '@/lib/ui-prefs':`export const isChildWindow=()=>!!window.__child;`,
    '@/lib/doc-window':`export const closeCurrentSurface=async(child)=>{window.closedCount=(window.closedCount||0)+1;window.closedChild=child;};export const openAppPath=async(path)=>{(window.openedPaths=window.openedPaths||[]).push(path);return '';};`,
    '@/lib/hi-sec':`export const confirmHiSecDelete=async()=>null;export const askHiSecPin=async()=>null;`,
  };
  try {
    const {rolldown}=await import(pathToFileURL(require.resolve('rolldown')).href);
    const entry=path.join(tmp,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import {createRoot} from 'react-dom/client';import * as U from ${JSON.stringify(path.join(root,'src/lib/unsaved.ts'))};import {ExpenseEntry} from ${JSON.stringify(path.join(root,'src/components/expense-entry.tsx'))};window.U=U;createRoot(document.getElementById('app')).render(React.createElement(ExpenseEntry));`);
    const bundle=await rolldown({input:entry,platform:'browser',cwd:root,transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'fixture-boundaries',resolveId(s){if(s in mocks)return '\0fixture:'+s;if(s.startsWith('@/')){const p=path.join(root,'src',s.slice(2));return fs.existsSync(p+'.tsx')?p+'.tsx':p+'.ts';}if(['react','react-dom/client','react/jsx-runtime'].includes(s))return require.resolve(s);return null;},load(id){if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];}}]});
    const built=await bundle.generate({format:'iife'});await bundle.close();
    const {compile}=await import(pathToFileURL(require.resolve('@tailwindcss/node')).href),{Scanner}=require('@tailwindcss/oxide');
    const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:root,onDependency(){}});
    const css=compiler.build(new Scanner({sources:[{base:path.join(root,'src'),pattern:'**/*.{ts,tsx}',negated:false}]}).scan());
    const browser=await chromium.launch({headless:true});
    try {
      const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      const open=async(child)=>{
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => route.request().isNavigationRequest() ? route.fulfill({
          contentType: 'text/html',
          body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><div id="app"></div>`,
        }) : route.abort());
        await page.goto('http://expense-entry.test/');
        await page.evaluate((c)=>{window.__child=c;window.fixture={expenses:[{code:'11005',name:'Rent'},{code:'11006',name:'Fuel'}],cash:[{code:'1002',name:'Cash'},{code:'1001',name:'Bank'}],groups:[{id:'office',name:'Office expenses',rememberAmounts:true,items:[{code:'11005',amount:200,narration:'Rent'},{code:'11006',amount:100,narration:'Fuel'}]}]};},child);
        await page.addScriptTag({content:built.output[0].code});
        await page.getByRole('button',{name:'Office expenses',exact:false}).waitFor();
        return {page,errors};
      };
      // nothing typed: Close just closes
      let {page,errors}=await open(true);
      const panel = page.locator('.sjmr-expense-window');
      const start = await panel.boundingBox();
      await page.mouse.move(start.x + start.width - 4, start.y + start.height - 4);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width + 116, start.y + start.height - 4, {steps: 8});
      await page.mouse.up();
      const adjustedWidth = (await panel.boundingBox()).width;
      assert.ok(adjustedWidth > start.width + 80, 'the real resize handle increases the form width');
      await page.getByRole('button', {name:'Maximize expense window'}).click();
      await page.getByRole('button', {name:'Restore expense window'}).click();
      assert.equal((await panel.boundingBox()).width, adjustedWidth);
      await page.getByRole('button',{name:'Close expense entry',exact:true}).click();
      await page.waitForFunction(()=>window.closedCount===1);
      assert.equal(await page.evaluate(()=>window.U.discardAsk()),null,'no question when nothing is typed');
      assert.deepEqual(errors,[]);await page.close();
      // lines typed: Close asks first; Cancel keeps the form, Discard closes
      ({page,errors}=await open(true));
      const reopened = page.locator('.sjmr-expense-window');
      assert.equal((await reopened.boundingBox()).width, adjustedWidth, 'a new window restores the adjusted width');
      await page.setViewportSize({width: 390, height: 844});
      assert.ok((await reopened.boundingBox()).width <= 390, 'the saved width fits a narrow screen');
      await page.setViewportSize({width: 1366, height: 900});
      assert.equal((await reopened.boundingBox()).width, adjustedWidth, 'a narrow screen does not overwrite the saved width');
      await page.getByRole('button',{name:'Office expenses',exact:false}).click();
      await page.getByRole('button',{name:'Check all',exact:true}).click();
      await page.getByLabel('Expense amount 1',{exact:true}).fill('250');await page.getByLabel('Expense amount 1',{exact:true}).press('Enter');
      await page.getByRole('button',{name:'Close expense entry',exact:true}).click();
      await page.waitForFunction(()=>window.U.discardAsk()!==null);
      assert.equal(await page.evaluate(()=>window.closedCount||0),0,'the window is not closed while the question is open');
      await page.evaluate(()=>window.U.answerDiscard(false));
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(()=>window.closedCount||0),0,'Cancel keeps the form');
      assert.equal(await page.getByLabel('Expense amount 1',{exact:true}).inputValue(),'250');
      await page.getByRole('button',{name:'Close expense entry',exact:true}).click();
      await page.waitForFunction(()=>window.U.discardAsk()!==null);
      await page.evaluate(()=>window.U.answerDiscard(true));
      await page.waitForFunction(()=>window.closedCount===1);
      assert.deepEqual(errors,[]);await page.close();
      // in the main window (not its own window) Close closes the form: it must not open Journals
      ({page,errors}=await open(false));
      await page.getByRole('button',{name:'Close expense entry',exact:true}).click();
      await page.waitForFunction(()=>window.closedCount===1);
      assert.equal(await page.evaluate(()=>window.closedChild),false,'the main window uses the normal close (back to where it came from)');
      assert.deepEqual(await page.evaluate(()=>window.openedPaths||[]),[],'Close does not open the Journals form');
      assert.deepEqual(errors,[]);await page.close();
    } finally {await browser.close();}
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
