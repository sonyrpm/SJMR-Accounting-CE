import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');

test('Fix 673: PAID stamp: date, company default, places inside the table, size, uneven ink, and a real PDF',{ skip: BROWSER_SKIP,timeout:300000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-fix673-'));const shots=process.env.SJMR_SHOTS?path.join(process.env.SJMR_SHOTS,'fix673'):path.join(dir,'shots');fs.mkdirSync(shots,{recursive:true});let browser;
 try{
  const entry=path.join(dir,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import{createRoot}from'react-dom/client';import{PrintSheet}from ${JSON.stringify(path.join(root,'src/components/print-sheet.tsx'))};import{toSheet}from ${JSON.stringify(path.join(root,'src/lib/print-doc.ts'))};import{parsePrintOpts}from ${JSON.stringify(path.join(root,'src/lib/invoice-theme.ts'))};import{captureForTest}from ${JSON.stringify(path.join(root,'src/lib/pdf-service.ts'))};window.capturePdf=()=>captureForTest(document,'http://stamp.test');const app=createRoot(document.getElementById('app'));let key=0;window.sheet=toSheet;window.opts=parsePrintOpts;window.update=(kind,settings,data)=>app.render(React.createElement(PrintSheet,{key,kind,settings,doc:toSheet(kind,data)}));window.mount=(kind,settings,data)=>app.render(React.createElement(PrintSheet,{key:++key,kind,settings,doc:toSheet(kind,data)}));`);
  const extraCss=[];const {rolldown}=await import('rolldown');const bundle=await rolldown({input:entry,platform:'browser',cwd:root,logLevel:'silent',resolve:{alias:{'@':path.join(root,'src')}},transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'print-fixture',transform(code,id){if(id.endsWith('/src/lib/pdf-service.ts'))return code.replace(/import \{ netSessionId \} from [^;]+;/,'const netSessionId=()=>"";')+'\nexport {capturePrintHtml as captureForTest};';},resolveId(s,importer){if(['react','react/jsx-runtime','react-dom/client'].includes(s))return require.resolve(s);if(s.endsWith('.css')||s.endsWith('.css?raw'))return path.resolve(path.dirname(importer),s);},load(id){if(id.endsWith('.css?raw'))return `export default ${JSON.stringify(fs.readFileSync(id.slice(0,-4),'utf8'))}`;if(id.endsWith('.css')){extraCss.push(fs.readFileSync(id,'utf8'));return {code:'export default ""',moduleType:'js'};}}}]});const output=await bundle.generate({format:'iife'});await bundle.close();
  const {compile}=await import('@tailwindcss/node'),{Scanner}=await import('@tailwindcss/oxide');const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:path.join(root,'src'),onDependency(){}});const scanner=new Scanner({sources:[{base:root,pattern:'src/**/*.{ts,tsx}',negated:false}]});const css=compiler.build(scanner.scan())+extraCss.join('\n');
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1100,height:1400}});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="app" class="print-stage"></div>');await page.addStyleTag({content:css});await page.emulateMedia({media:'screen'});await page.addScriptTag({content:output.output[0].code});
  const data={id:'saved',invoiceNo:'2026/114',invoiceDate:'2026-11-01',paidOn:'2026-11-18',status:'PAID',paymentMethod:'CASH',paidAmount:1050,balance:0,customerName:'Demo Customer',subtotal:1000,discount:0,vatAmount:50,totalAmount:1050,items:[{description:'RO membrane replacement',quantity:1,unitPrice:1000,amount:1000,vatAmount:50},{description:'Installation',quantity:1,unitPrice:0,amount:0,vatAmount:0}]};
  const base={company_name:'EXAMPLE WATER TREATMENT TRADING',currency:'AED',tax_regime:'AE',invoice_text_size:'small',invoice_lang:'both'};
  async function mount(kind,settings,d=data){await page.evaluate(({kind,settings,d})=>window.mount(kind,settings,d),{kind,settings,d});await page.locator('.invoice-page').first().waitFor();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
  const withStamp=(paid,extra={},s={})=>({...base,...s,invoice_design:s.invoice_design||'newcw',invoice_print_opts:JSON.stringify({expandTable:true,fitNumbers:false,...(paid?{paidStamp:paid}:{}),...extra})});
  const count=()=>page.locator('[data-received-stamp]').count();
  // company default: old books (null / unset) show it, a new company (false) hides it, a saved choice wins, the old Hide tick still hides it
  await mount('invoice',withStamp(null));assert.equal(await count(),1,'old books keep the stamp');
  await mount('invoice',withStamp(null,{},{paid_stamp_on:null}));assert.equal(await count(),1);
  await mount('invoice',withStamp(null,{},{paid_stamp_on:false}));assert.equal(await count(),0,'new company: hidden');
  await mount('invoice',withStamp({on:true},{},{paid_stamp_on:false}));assert.equal(await count(),1,'switch on in Invoice Design wins');
  await mount('invoice',withStamp({on:false}));assert.equal(await count(),0,'switch off wins');
  await mount('invoice',withStamp(null,{hideReceivedStamp:true}));assert.equal(await count(),0,'old Hide tick');
  // date: last receipt date, else the invoice date, hidden by the switch
  await mount('invoice',withStamp({}));let text=await page.locator('[data-received-stamp]').textContent();assert.match(text,/18 NOV 2026/);assert.match(text,/PAID/);assert.doesNotMatch(text,/RECEIVED/);
  await mount('invoice',withStamp({}),{...data,paidOn:''});text=await page.locator('[data-received-stamp]').textContent();assert.match(text,/1 NOV 2026/,'no receipt date: invoice date');
  await mount('invoice',withStamp({date:false}));text=await page.locator('[data-received-stamp]').textContent();assert.doesNotMatch(text,/NOV/);
  await mount('invoice',withStamp({arabic:true}));assert.match(await page.locator('[data-received-stamp]').textContent(),/مدفوع/);
  await mount('invoice',withStamp({arabic:true},{},{invoice_lang:'en'}));assert.doesNotMatch(await page.locator('[data-received-stamp]').textContent(),/مدفوع/,'English layout: no Arabic word');
  // uneven ink
  await mount('invoice',withStamp({uneven:true}));assert.equal(await page.locator('[data-received-stamp] filter').count(),1);
  await mount('invoice',withStamp({uneven:false}));assert.equal(await page.locator('[data-received-stamp] filter').count(),0);
  // size: 42 mm at 100 %
  const widthMm=async()=>page.locator('[data-received-stamp]').evaluate(el=>parseFloat(el.style.width));
  for(const [pct,mm] of [[100,42],[50,21],[250,105],[10,16.8],[999,105]]){await mount('invoice',withStamp({sizePct:pct}));assert.ok(Math.abs(await widthMm()-mm)<0.01,`size ${pct}`);}
  // places and nudge: always inside the table
  const inside=async(tag)=>{const r=await page.locator('[data-received-stamp]').evaluate(el=>{const page=el.closest('article'),t=page.querySelector('.invoice-a4-table,table.g-body').closest('.g-items')||page.querySelector('.invoice-a4-table,table.g-body'),a=el.getBoundingClientRect(),b=t.getBoundingClientRect();return{l:a.left-b.left,r:b.right-a.right,t:a.top-b.top,b:b.bottom-a.bottom,cx:a.left+a.width/2-b.left,cy:a.top+a.height/2-b.top,w:b.width,h:b.height,sw:a.width,sh:a.height}});assert.ok(r.l>=-1.5&&r.r>=-1.5&&r.t>=-1.5&&r.b>=-1.5,`${tag}: stamp inside the table ${JSON.stringify(r)}`);return r;};
  for(const layout of ['newcw','newcw2','newcw3','newcw4','tally','tally2','boxed','classic','banded','formal','zoho','gst-tally','gst-professional','gst-zoho','gst-sample1']){
   const set=(p)=>({...base,tax_regime:layout.startsWith('gst-')?'IN':'AE',invoice_design:layout,invoice_print_opts:JSON.stringify({expandTable:true,expandModern:true,fitNumbers:false,paidStamp:p})});
   const at={};
   for(const place of ['desc','mid','amt','bot']){await mount('invoice',set({place}));at[place]=await inside(`${layout} ${place}`);}
   assert.ok(at.mid.cx>at.desc.cx-1,`${layout}: middle is right of the description column`);assert.ok(at.amt.cx>at.mid.cx,`${layout}: amount columns are right of the middle`);assert.ok(at.bot.cy>at.desc.cy,`${layout}: bottom is lower`);
   await mount('invoice',set({place:'desc',xMm:10,yMm:-5}));const moved=await inside(`${layout} nudge`);assert.ok(moved.cx>at.desc.cx+20,`${layout}: x nudge moves right`);assert.ok(moved.cy<at.desc.cy-8,`${layout}: y nudge moves up`);
   await mount('invoice',set({place:'amt',xMm:60,yMm:60,sizePct:250}));await inside(`${layout} biggest and furthest`);
   await mount('invoice',set({place:'mid',xMm:-60,yMm:-60}));await inside(`${layout} furthest the other way`);
  }
  if(process.env.SJMR_SHOTS){const many={...data,items:Array.from({length:30},(_,i)=>({...data.items[0],description:`Service component ${i+1}`}))};for(const layout of ['newcw','tally','banded','formal','zoho','gst-tally','gst-professional','gst-zoho','gst-sample1']){const set={...base,tax_regime:layout.startsWith('gst-')?'IN':'AE',invoice_design:layout,invoice_print_opts:JSON.stringify({expandTable:true,fitNumbers:false,paidStamp:{place:'desc'}})};for(const [tag,d] of [['few',data],['full',many]]){await mount('invoice',set,d);await page.locator('.invoice-page').last().screenshot({path:path.join(shots,`${layout}-${tag}.png`)});}}}
  // a real PDF of the final export: one page, red ink, uneven ink and clean ink
  const settings=withStamp({place:'desc',uneven:true});await mount('invoice',settings);
  for(const uneven of [true,false]){
   await mount('invoice',withStamp({uneven}));
   const html=await page.evaluate(()=>window.capturePdf());fs.writeFileSync(path.join(shots,`export-${uneven?'uneven':'clean'}.html`),html);
   const copy=await browser.newPage({viewport:{width:1100,height:1400}});await copy.emulateMedia({media:'print'});await copy.setContent(html);
   const pdf=await copy.pdf({path:path.join(shots,`paid-${uneven?'uneven':'clean'}.pdf`),format:'A4',preferCSSPageSize:true,printBackground:true});assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);await copy.close();
  }
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
