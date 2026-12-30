// Fix 673: the Invoice Design card of the PAID stamp, in a real browser: switch, ink, place, size - / + / box, arrows, centre, tilt, strength, date, Arabic word.
import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');

test('Fix 673: the PAID stamp card changes every option',{ skip: BROWSER_SKIP,timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-fix673-card-'));let browser;
 try{
  const entry=path.join(dir,'entry.tsx');
  fs.writeFileSync(entry,`import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{PaidStampCard}from ${JSON.stringify(path.join(root,'src/components/paid-stamp-card.tsx'))};import{PAID_DEFAULTS,paidStampShown}from ${JSON.stringify(path.join(root,'src/lib/paid-stamp.ts'))};
function App(){const[v,setV]=useState({...PAID_DEFAULTS});const[ar,setAr]=useState(false);window.setArabic=setAr;window.read=()=>v;return React.createElement('div',{style:{width:460}},React.createElement(PaidStampCard,{value:v,shown:paidStampShown({paidStamp:v},{paid_stamp_on:false}),arabicLayout:ar,onChange:(n)=>{setV(n);}}));}
createRoot(document.getElementById('app')).render(React.createElement(App));`);
  const {rolldown}=await import('rolldown');
  const bundle=await rolldown({input:entry,platform:'browser',cwd:root,logLevel:'silent',resolve:{alias:{'@':path.join(root,'src')}},transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'resolve-react',resolveId(s,importer){if(['react','react/jsx-runtime','react-dom/client'].includes(s))return require.resolve(s);if(s.endsWith('.css')||s.endsWith('.css?raw'))return path.resolve(path.dirname(importer),s);},load(id){if(id.endsWith('.css?raw'))return 'export default ""';if(id.endsWith('.css'))return {code:'export default ""',moduleType:'js'};}}]});
  const out=await bundle.generate({format:'iife'});await bundle.close();
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:800,height:1200}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<div id="app"></div>');await page.addScriptTag({content:out.output[0].code});await page.locator('[data-paid-stamp-card]').waitFor();
  const val=async()=>{await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));return page.evaluate(()=>window.read());};
  // off by default for a new company: every control is disabled
  assert.equal(await page.getByRole('switch',{name:/Show paid stamp/}).isChecked(),false);
  assert.equal(await page.getByLabel('Make the paid stamp bigger').isDisabled(),true);
  await page.getByRole('switch',{name:/Show paid stamp/}).check();assert.equal((await val()).on,true);
  assert.equal(await page.getByLabel('Make the paid stamp bigger').isDisabled(),false);
  // size: - and + (5 %), Shift (1 %), the box, the limits
  const big=page.getByLabel('Make the paid stamp bigger'),small=page.getByLabel('Make the paid stamp smaller'),box=page.getByLabel('Paid stamp size in percent');
  await big.click();assert.equal((await val()).sizePct,105);await small.click();await small.click();assert.equal((await val()).sizePct,95);
  await big.click({modifiers:['Shift']});assert.equal((await val()).sizePct,96);
  await box.fill('150');assert.equal((await val()).sizePct,150);
  await box.fill('900');assert.equal((await val()).sizePct,250);await big.click();assert.equal((await val()).sizePct,250);
  await box.fill('10');assert.equal((await val()).sizePct,40);await small.click();assert.equal((await val()).sizePct,40);
  // place, ink
  await page.getByLabel('Paid stamp place').selectOption('amt');assert.equal((await val()).place,'amt');
  const ink=page.getByRole('switch',{name:/Uneven ink/});assert.equal(await ink.isChecked(),true);await ink.uncheck();assert.equal((await val()).uneven,false);
  // arrows: 0.5 mm, Shift 0.1 mm, centre
  await page.getByLabel('Move paid stamp right').click();await page.getByLabel('Move paid stamp right').click();await page.getByLabel('Move paid stamp up').click();
  assert.deepEqual([(await val()).xMm,(await val()).yMm],[1,-0.5]);
  await page.getByLabel('Move paid stamp left').click({modifiers:['Shift']});assert.equal((await val()).xMm,0.9);
  await page.getByLabel('Move paid stamp down').click();await page.getByLabel('Move paid stamp down').click();assert.equal((await val()).yMm,0.5);
  await page.getByLabel('Centre the paid stamp').click();assert.deepEqual([(await val()).xMm,(await val()).yMm],[0,0]);
  // tilt, strength, date, Arabic (only when the layout prints Arabic)
  await page.getByLabel('Paid stamp tilt').fill('-3');assert.equal((await val()).tiltDeg,-3);
  await page.getByLabel('Paid stamp strength').fill('60');assert.equal((await val()).strengthPct,60);
  await page.getByRole('switch',{name:/Show the date/}).uncheck();assert.equal((await val()).date,false);
  const arabic=page.getByRole('switch',{name:/Arabic word/});assert.equal(await arabic.isDisabled(),true);
  await page.evaluate(()=>window.setArabic(true));assert.equal(await arabic.isDisabled(),false);await arabic.check();assert.equal((await val()).arabic,true);
  // switch off again: the card keeps the settings but is greyed out
  await page.getByRole('switch',{name:/Show paid stamp/}).uncheck();assert.equal((await val()).on,false);assert.equal(await big.isDisabled(),true);
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
