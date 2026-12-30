import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import test from 'node:test';import {createRequire} from 'node:module';import {chromium} from 'playwright';
// Fix 458: pictures go to a folder every machine may write (GitHub's runner cannot write /workspace).
const SHOTS=process.env.SJMR_TEST_SCREENSHOTS||path.join(os.tmpdir(),'sjmr-test-shots');
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');
test('customer and vendor history focus checked quantities and select values for replacement on desktop and touch',{ skip: BROWSER_SKIP,timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-history-focus-'));let browser;
 try{
  const mocks={
   '@/lib/use-app':`export const useApp=()=>({staff:{user_id:'history-test'}});`,
   '@/lib/server/purchases':`export const listPurchaseOrders=async()=>[];`,
   '@tanstack/react-router':`import React from 'react';export const useNavigate=()=>()=>{};export const Link=({children})=>React.createElement('a',null,children);`,
   '@/lib/server/price-memory':`const rows=[{itemId:'a',itemName:'Filter A',price:50,date:'2026-11-19',docNo:'114',purchaseNo:'PUR/114',docId:'doc-a'},{itemId:'b',itemName:'Filter B',price:25,date:'2026-11-19',docNo:'113',docId:'doc-b'}];export const customerItemHistory=async()=>rows;export const vendorItemHistory=async()=>rows;export const recentCustomerInvoices=async()=>[];export const recentVendorBills=async()=>[];`,
   '@/lib/doc-window':`export const openAppPath=async()=>'';`,
  };
  const entry=path.join(dir,'entry.tsx');fs.writeFileSync(entry,`import React from'react';import{createRoot}from'react-dom/client';import{PriceMemoryPanel}from ${JSON.stringify(path.join(root,'src/components/price-memory.tsx'))};const app=createRoot(document.getElementById('app'));let key=0;window.mount=kind=>{window.loaded=null;app.render(React.createElement(PriceMemoryPanel,{key:++key,kind,enabled:true,partyId:'party',party:{kind,customerId:'party',supplierId:'party'},fresh:true,onApply:payload=>{window.loaded=payload;}}));};`);
  const {rolldown}=await import('rolldown');const bundle=await rolldown({input:entry,platform:'browser',cwd:root,logLevel:'silent',transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'history-fixture',resolveId(s){if(s in mocks)return '\0mock:'+s;if(s.startsWith('@/')){const p=path.join(root,'src',s.slice(2));return fs.existsSync(p+'.tsx')?p+'.tsx':p+'.ts';}if(['react','react/jsx-runtime','react-dom/client'].includes(s))return require.resolve(s);},load(id){if(id.startsWith('\0mock:'))return mocks[id.slice(6)];}}]});const output=await bundle.generate({format:'iife'});await bundle.close();
  const {compile}=await import('@tailwindcss/node'),{Scanner}=await import('@tailwindcss/oxide');const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:path.join(root,'src'),onDependency(){}});const scanner=new Scanner({sources:[{base:root,pattern:'src/**/*.{ts,tsx}',negated:false}]});const css=compiler.build(scanner.scan());
  browser=await chromium.launch({headless:true});
  for(const touch of [false,true]){
   const context=await browser.newContext({viewport:{width:touch?390:1280,height:900},isMobile:touch,hasTouch:touch});const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://history.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>'}):r.abort());await page.goto('http://history.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
   const click=locator=>touch?locator.tap():locator.click();
   const selected=locator=>locator.evaluate(el=>document.activeElement===el&&el.selectionStart===0&&el.selectionEnd===el.value.length);
   for(const kind of ['invoice','quotation','proforma','bill','order']){
    await page.evaluate(kind=>window.mount(kind),kind);const history=page.getByRole('button',{name:kind==='bill'||kind==='order'?'Vendor Item History':'Customer Item History',exact:true});await click(history);
    const dialog=page.getByRole('dialog',{name:kind==='bill'||kind==='order'?'Vendor Item History':'Customer Item History',exact:true});
    await dialog.getByRole('checkbox',{name:'Select Filter A',exact:true}).waitFor();
    assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true,'dialog has no horizontal overflow');
    assert.equal(await page.locator('.sjmr-history-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'history content fits desktop/mobile');
    await dialog.getByText(kind==='bill'||kind==='order'?'Bill PUR/114':'Invoice 114',{exact:true}).waitFor();
    const search=dialog.getByRole('searchbox',{name:'Search item history'});
    await search.fill('no-such-item');await dialog.getByText('No items match your search.',{exact:true}).waitFor();await search.fill('Filter A');
    assert.equal(await dialog.getByRole('checkbox',{name:/^Select Filter /}).count(),1);
    if(!touch){await dialog.getByRole('checkbox',{name:'Select all visible items',exact:true}).check();await search.fill('');assert.equal(await dialog.getByRole('checkbox',{name:'Select Filter B',exact:true}).isChecked(),false,'select all only affects search results');await dialog.getByRole('checkbox',{name:'Select all visible items',exact:true}).check();await dialog.getByRole('checkbox',{name:'Select all visible items',exact:true}).uncheck();}
    else await search.fill('');
    const a=page.getByRole('checkbox',{name:'Select Filter A',exact:true}),qa=page.getByRole('textbox',{name:'Quantity to load for Filter A',exact:true});await a.waitFor();await click(a);assert.equal(await selected(qa),true,`${kind} ${touch}: checking focuses and selects quantity`);
    await page.keyboard.type('12.5');assert.equal(await qa.inputValue(),'12.5','typing replaces the default 1');
    await click(page.getByRole('heading',{name:kind==='bill'||kind==='order'?'Vendor Item History':'Customer Item History',exact:true}));await click(qa);assert.equal(await selected(qa),true,`${kind} ${touch}: focus by click/tap selects the full edited value`);
    await page.keyboard.type('4');assert.equal(await qa.inputValue(),'4');
    const b=page.getByRole('checkbox',{name:'Select Filter B',exact:true}),qb=page.getByRole('textbox',{name:'Quantity to load for Filter B',exact:true});await click(b);assert.equal(await selected(qb),true);await page.keyboard.type('7');assert.equal(await qb.inputValue(),'7');
    await click(b);assert.equal(await qb.evaluate(el=>document.activeElement===el),false,'unchecking does not send focus to quantity');assert.equal(await qa.inputValue(),'4');
    if(!touch){await qa.focus();assert.equal(await selected(qa),true,'keyboard/programmatic focus selects all');}
    if(kind==='order'){fs.mkdirSync(SHOTS+'/history-qty-focus',{recursive:true});await page.screenshot({path:SHOTS+'/history-qty-focus/'+(touch?'mobile':'desktop')+'.png',fullPage:true});}
    await click(page.getByRole('button',{name:/^Load to /}));await page.waitForFunction(()=>window.loaded!==null);const loaded=await page.evaluate(()=>window.loaded);assert.equal(loaded.items.length,1);assert.equal(loaded.items[0].itemId,'a');assert.equal(loaded.items[0].quantity,4);assert.equal(loaded.items[0].unitPrice,50);
   }
   assert.deepEqual(errors,[]);await context.close();
  }
 }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
