import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
// Fix 458: pictures go to a folder every machine may write (GitHub's runner cannot write /workspace).
const SHOTS=process.env.SJMR_TEST_SCREENSHOTS||path.join(os.tmpdir(),'sjmr-test-shots');
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');

test('credit-note entry searches customers, selects one invoice, caps remaining returns and refreshes after a stale save on desktop and phone',{ skip: BROWSER_SKIP,timeout:90000},async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-credit-ui-'));
 const mocks={
  '@/components/new-doc-button':`export const NewDocButton=()=>null;`,
  '@tanstack/react-router':`export const createFileRoute=()=>config=>config;export const useNavigate=()=>()=>{};`,
  '@/lib/use-app':`export const useApp=()=>({can:()=>true,settings:{currency:'AED',smart_party_lists:true,invoice_print_opts:'{}'}});`,
  '@/lib/server/masters':`export const listCustomers=async()=>[{id:'c1',customer_code:'C1',name:'Buyer Trading',phone1:'0555123456',phone2:'',email:'accounts@buyer.test',trn:'TAX001',address:'Demo office',balance:100},{id:'c2',customer_code:'C2',name:'Other customer',phone1:'999',balance:0}];`,
  '@/lib/server/sales':`export const creditNoteInvoices=async()=>{if(window.failInvoices)throw Error('Invoice list unavailable');return {rows:[{id:'i1',invoiceNo:'INV-1',date:'2026-10-20',total:42,credited:21,availableCredit:21},{id:'i2',invoiceNo:'INV-2',date:'2026-10-21',total:63,credited:0,availableCredit:63}],hasMore:false};};
    export const creditNoteReturnSource=async({data})=>{if(window.failSource)throw Error('Return quantities unavailable');if(data.invoiceId==='i1'&&window.delayFirst)await new Promise(r=>setTimeout(r,100));const second=data.invoiceId==='i2',remaining=second?6:window.remaining??2;return {id:data.invoiceId,invoiceNo:second?'INV-2':'INV-1',date:'2026-10-20',total:second?63:42,credited:second?0:21,availableCredit:second?63:21,roundOffAmount:0,creditedRoundOff:0,placeOfSupplyId:'',jobId:'',vatKind:'STANDARD',vatRatePct:5,lines:[{id:second?'l2':'l1',itemId:'A',description:second?'Second invoice item':'Filter cartridge',extraDesc:'',unit:'NOS',quantity:second?6:4,returnedQuantity:second?0:4-remaining,availableQuantity:remaining,unitPrice:10,amount:second?60:40,vatAmount:second?3:2}]};};
    export const saveCreditNote=async({data})=>{window.saveCalls=(window.saveCalls||0)+1;await new Promise(r=>setTimeout(r,50));if(window.stale){window.stale=false;window.remaining=1;throw Error('The returned quantity exceeds the quantity remaining on the invoice.');}window.savedPayload=data;return {id:'saved',creditNoteNo:'CN/1'};};`,
  '@/lib/server/tax-rates':`export const listTaxRates=async()=>[{isDefault:true,isActive:true,rate:5}];export const lineTaxDefault=async()=>({taxRateId:'',source:'document'});export const getTaxDefault=async()=>({taxRateId:''});export const setTaxDefault=async()=>({ok:true});`,
  '@/lib/server/places':`export const listPlaces=async()=>[];`,
  '@/components/job-picker':`export const useJobChoices=()=>({enabled:false,jobs:[]});export const JobSelect=()=>null;`,
  '@/components/next-doc-hint':`import React from 'react';export const useNextDocNo=()=>({no:'CN/1',warning:''});export const NextDocHint=()=>React.createElement('p',null,'Next credit note: assigned on save');`,
  '@/components/row-actions':`import React from 'react';export const RowActions=()=>React.createElement('div',null,React.createElement('button',null,'Print'),React.createElement('button',null,'PDF'));`,
  '@/lib/ui-prefs':`export const childSearchFlag=()=>undefined;export const locationKeepingChild=p=>p;`,
  '@/lib/save-hold':`export const useSaveGate=()=>({hold:false,afterSuccess(){},afterError(){}});`,
  '@/lib/confirm-transaction':`export const confirmTransactionSave=async()=>true;`,
  '@/lib/server/sale-facts':`export const saleFacts=async()=>({party:{balance:100,limit:null,overdue:0,overdueCount:0,oldestDays:0},items:{}});`,
  '@/lib/server/doc-numbers':`export const previewNextNumber=async()=>({no:'CN/1',warning:''});export const skipNextVoucherNumber=async()=>({});`,
  '@/components/gst-portal-box':`export const GstPortalBox=()=>null;`,
  '@/components/einvoice-button':`import React from 'react';export const EInvoicePanel=()=>React.createElement('div',{'data-einvoice-panel':'1'},'E-invoice');`,
  '@/lib/whatsapp-client':`export const queuePostedWhatsApp=async()=>'';export const appendWhatsAppNote=(s,e)=>s+e;`,
 };
 try{
  const {rolldown}=await import(pathToFileURL(require.resolve('rolldown')).href);
  const entry=path.join(tmp,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query';import {Route} from ${JSON.stringify(path.join(root,'src/routes/_authed/credit-notes/new.tsx'))};const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});createRoot(document.getElementById('app')).render(React.createElement(QueryClientProvider,{client},React.createElement(Route.component)));`);
  const bundle=await rolldown({input:entry,platform:'browser',cwd:root,transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'credit-fixtures',resolveId(s){if(s in mocks)return '\0fixture:'+s;if(s.startsWith('@/')){const p=path.join(root,'src',s.slice(2));return fs.existsSync(p+'.tsx')?p+'.tsx':p+'.ts';}if(['react','react-dom/client','react/jsx-runtime','@tanstack/react-query'].includes(s))return require.resolve(s);return null;},load(id){if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];}}]});
  const built=await bundle.generate({format:'iife'});await bundle.close();
  const {compile}=await import(pathToFileURL(require.resolve('@tailwindcss/node')).href),{Scanner}=require('@tailwindcss/oxide');
  const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:root,onDependency(){}});
  const css=compiler.build(new Scanner({sources:[{base:path.join(root,'src'),pattern:'**/*.{ts,tsx}',negated:false}]}).scan());
  const browser=await chromium.launch({headless:true});
  try{
   for(const size of [{width:1366,height:900},{width:390,height:844}]){
    const page=await browser.newPage({viewport:size});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());
    await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><div id="app"></div>`);await page.addScriptTag({content:built.output[0].code});
    const search=page.getByRole('combobox');await search.fill('Buyer 0555');await page.getByRole('option').filter({hasText:'Buyer Trading'}).waitFor();await page.waitForFunction(()=>document.querySelectorAll('[role=option]').length===1);assert.equal(await page.getByRole('option').count(),1);await page.getByRole('option').click();
    const first=page.getByLabel('Select invoice INV-1',{exact:true}),second=page.getByLabel('Select invoice INV-2',{exact:true});await first.waitFor();
    await page.evaluate(()=>window.delayFirst=true);/* Fix 858: on the PC the list closes to one line once the invoice is read */const openList=async()=>{const b=page.getByRole('button',{name:'Change invoice',exact:true});if(await b.count())await b.click();};
    await first.click();await second.click();await page.getByLabel('Return quantity for Second invoice item',{exact:true}).waitFor();await page.waitForTimeout(140);await openList();assert.equal(await first.isChecked(),false);assert.equal(await second.isChecked(),true);assert.equal(await page.getByLabel('Return quantity for Filter cartridge').count(),0,'late response cannot replace the selected invoice');
    await first.click();const qty=page.getByLabel('Return quantity for Filter cartridge',{exact:true});await qty.waitFor();if(size.width>640)await page.locator('[data-chosen-invoice]').getByText('INV-1',{exact:true}).waitFor();else assert.equal(await page.locator('table[aria-label="Customer invoices"] input:checked').count(),1);
    const row=qty.locator('xpath=ancestor::tr');assert.deepEqual(await row.locator('td').allTextContents().then(c=>c.slice(2,5)),['4','2','2']);
    await page.getByLabel('Return item Filter cartridge',{exact:true}).check();assert.equal(await qty.inputValue(),'2');
    const issue=page.getByRole('button',{name:'Issue credit note',exact:true});assert.equal(await issue.isDisabled(),true,'reason required');await page.getByLabel('Reason · required',{exact:true}).fill('Goods returned');assert.equal(await issue.isEnabled(),true);
    await qty.fill('3');assert.equal(await issue.isDisabled(),true);await page.getByText('Maximum 2',{exact:true}).waitFor();await qty.fill('2');assert.equal(await issue.isEnabled(),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no page overflow; tables scroll inside their cards');
    fs.mkdirSync(SHOTS+'/credit-note-entry',{recursive:true});await page.screenshot({path:`${SHOTS}/credit-note-entry/form-${size.width}.png`,fullPage:true});
    await page.evaluate(()=>window.stale=true);await issue.click();await page.getByText('The returned quantity exceeds the quantity remaining on the invoice.',{exact:true}).waitFor();await page.getByText('Maximum 1',{exact:true}).waitFor();assert.equal(await issue.isDisabled(),true,'refresh after rejected stale save applies new cap');
    await qty.fill('1');await issue.dblclick();await page.getByText('Credit note CN/1 saved',{exact:true}).waitFor();await page.locator('[data-einvoice-panel]').waitFor();const payload=await page.evaluate(()=>window.savedPayload);assert.equal(payload.invoiceId,'i1');assert.equal(payload.items.length,1);assert.equal(payload.items[0].quantity,1);assert.equal(payload.amount,10.5);assert.equal(await page.evaluate(()=>window.saveCalls),2,'one rejected attempt and one successful save, no duplicate');
    assert.deepEqual(errors,[]);await page.close();
   }
  }finally{await browser.close();}
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('credit-note print moves source and reason into the customer block without changing ordinary invoices',{ skip: BROWSER_SKIP,timeout:60000},async t=>{
 const dir=fs.mkdtempSync(path.join(root,'.credit-print-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {rolldown}=await import(pathToFileURL(require.resolve('rolldown')).href);
 const bundle=await rolldown({input:path.join(root,'src/components/print-sheet.tsx'),platform:'node',resolve:{alias:{'@':path.join(root,'src')}},external:['react','react/jsx-runtime'],logLevel:'silent',plugins:[{name:'raw-css',resolveId(s,importer){if(s.endsWith('.css')||s.endsWith('.css?raw'))return path.join(path.dirname(importer),s);},load(id){if(id.endsWith('.css'))return {code:'',moduleType:'js'};if(id.endsWith('.css?raw'))return {code:`export default ${JSON.stringify(fs.readFileSync(id.slice(0,-4),'utf8'))}`,moduleType:'js'};}}]});
 const output=path.join(dir,'sheet.mjs');await bundle.write({file:output,format:'esm'});await bundle.close();
 const {PrintSheet}=await import(pathToFileURL(output).href),{createElement}=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const css=fs.readFileSync(path.join(root,'src/styles.css'),'utf8').replace('@import "tailwindcss";',' ').replace('@theme {',':root {');
 const settings={company_name:'SJMR Demo Trading',currency:'AED',tax_regime:'AE',invoice_text_size:'small',invoice_print_opts:JSON.stringify({expandTable:true,terms:true,words:true,notes:false,showSubtotal:false,showTaxable:true,showVatTotal:true,signCustomer:true,signCompany:true})};
 const doc={no:'CN/0001',date:'2026-10-23',invoiceNo:'2026/0005',invoiceDate:'2026-10-20',invoiceTotal:945,invoiceSupplyValue:900,supplyDifference:225,customerCode:'C001',customerName:'DEMONSTRATION CUSTOMER TRADING COMPANY',subtotal:225,discount:0,vatAmount:11.25,totalAmount:236.25,terms:'Goods returned after inspection',items:[{description:'Filter cartridge',quantity:1,unit:'NOS',unitPrice:225,amount:225,vatAmount:11.25,vatRate:5}]};
 const browser=await chromium.launch({headless:true});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1100,height:1500}});await page.route('**/*',r=>r.abort());
 for(const design of ['boxed','classic','zoho','newcw','newcw2','newcw3','newcw4'])for(const language of ['en','both','ar']){
  const s={...settings,invoice_design:design,invoice_lang:language};
  const html=renderToStaticMarkup(createElement(PrintSheet,{kind:'credit-note',settings:s,doc}));await page.emulateMedia({media:'print'});await page.setContent(`<style>${css}</style>${html}`);
  const customer=page.locator('.invoice-meta .invoice-bill').first(),details=page.locator('.credit-note-refs').first();
  assert.ok((await customer.textContent()).includes('2026/0005'));assert.ok((await customer.textContent()).includes('Goods returned after inspection'));
  assert.ok(!(await details.textContent()).includes('Goods returned after inspection'));assert.ok((await details.textContent()).includes('675.00'));assert.ok((await details.textContent()).includes('225.00'));
  const meta=await page.locator('.credit-note-meta').first().boundingBox(),table=await page.locator('.invoice-a4-table').first().boundingBox();
  assert.ok(table.y>=meta.y+meta.height-1,`${design} ${language}: item table starts below both metadata panels`);
  assert.ok(await customer.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`${design} ${language}: customer fields fit`);
  if(design==='boxed'&&language==='both'){
   assert.ok(meta.height<170,'short credit-note header uses space below the customer instead of a crowded four-row right panel');
   fs.mkdirSync(SHOTS+'/credit-note-print',{recursive:true});await page.screenshot({path:SHOTS+'/credit-note-print/header-boxed.png',fullPage:true});
   const pdf=await page.pdf({path:SHOTS+'/credit-note-print/preview-boxed.pdf',format:'A4',printBackground:true,preferCSSPageSize:true});assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
  }
  const invoice=renderToStaticMarkup(createElement(PrintSheet,{kind:'invoice',settings:s,doc:{...doc,no:'INV-UNCHANGED'}}));assert.ok(!invoice.includes('credit-note-meta'));assert.ok(!invoice.includes('credit-note-correction'));
 }
});
