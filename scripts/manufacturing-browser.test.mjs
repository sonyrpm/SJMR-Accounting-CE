import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

// Fix 344: the Manufacturing screen in a real browser with fixture server actions.
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
let shared;
after(async () => {
  const s = shared && (await shared.catch(() => null));
  if (s) {
    await s.browser.close();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
const setup = () =>
  (shared ??= (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-mfg-browser-'));
    const mocks = {
      '@tanstack/react-router': `import React from 'react';export const createFileRoute=()=>opts=>({...opts,useSearch:()=>({})});export const Link=({children})=>React.createElement('a',null,children);`,
      '@tanstack/react-query': `import {useEffect,useState} from 'react';export const useQueryClient=()=>({invalidateQueries:async()=>{window.refetch&&window.refetch();}});export const useQuery=o=>{const [s,set]=useState({data:undefined,isPending:true,error:null});const run=()=>{if(o.enabled===false)return;Promise.resolve().then(()=>o.queryFn()).then(data=>set({data,isPending:false,error:null}),error=>set({data:undefined,isPending:false,error}));};useEffect(()=>{run();if(o.queryKey[0]==='manufacturing')window.refetch=run;},[]);return s;};`,
      '@/lib/use-app': `export const useApp=()=>({can:()=>true,settings:{currency:'AED'}});`,
      '@/lib/server/quotes': `export const getQuotation=async()=>({});`,
      '@/components/manufacturing-settings': `export const ManufacturingSettings=()=>null;`,
      '@/lib/report-export': `export const downloadExcel=async()=>{};export const printHtml=async()=>{};export const reportShell=()=>'';export const reportFrame=()=>'';export const companyBlock=()=>'';export const htmlEscape=s=>String(s);`,
      '@/lib/server/manufacturing': `
        const state=window.__mfg=window.__mfg||{previews:[],posts:[],reverses:[],ops:[{id:'b1',number:'ASB-1',kind:'BUILD',status:'POSTED',bom_id:'bom1',item_name:'RO machine',code:'M1',quantity:2,operation_date:'2026-11-16',cost:100,recovered_cost:0,loss:0,reason:'',reference:'',supervisor:'',item_id:'m'}]};
        export const manufacturingOverview=async()=>({enabled:true,canManage:true,items:[{id:'m',code:'M1',name:'RO machine',unit:'PCS',is_assembly:true,stock_qty:2,cost_price:50}],boms:[{id:'bom1',code:'B1',name:'Std',version:1,status:'APPROVED',item_id:'m',item_name:'RO machine',lines:[]}],operations:state.ops,accounts:[{code:'11046',name:'Loss'}]});
        export const previewManufacturing=async({data})=>{state.previews.push(data);return {lines:[],estimate:100,maxBuild:2,onHand:2,newOnHand:1,itemName:'RO machine'};};
        export const saveManufacturingBOM=async()=>({});export const setManufacturingBOMStatus=async()=>({});
        export const saveManufacturingOperation=async({data})=>{state.posts.push(data);if(data.draft.kind==='UNBUILD'&&!String(data.draft.reason||'').trim())throw new Error('Enter the reason for unbuilding');return {id:'x',number:'ASB-2',version:1,status:'POSTED'};};
        export const reverseManufacturingOperation=async({data})=>{state.reverses.push(data);if(!String(data.reason||'').trim())throw new Error('Enter the correction reason');return {id:data.id};};`,
    };
    const entry = path.join(dir, 'entry.tsx');
    fs.writeFileSync(
      entry,
      `import React from 'react';import {createRoot} from 'react-dom/client';import {Route} from ${JSON.stringify(path.join(root, 'src/routes/_authed/manufacturing.tsx'))};import {markUiPrefsReady} from ${JSON.stringify(path.join(root, 'src/lib/ui-prefs.ts'))};markUiPrefsReady(true);createRoot(document.getElementById('app')).render(React.createElement(Route.component));`,
    );
    const { rolldown } = await import('rolldown');
    const bundle = await rolldown({
      input: entry,
      platform: 'browser',
      cwd: root,
      transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [
        {
          name: 'mfg-fixtures',
          resolveId(s) {
            if (s in mocks) return '\0fixture:' + s;
            if (s.startsWith('@/')) {
              const p = path.join(root, 'src', s.slice(2));
              return fs.existsSync(p + '.tsx') ? p + '.tsx' : p + '.ts';
            }
            if (['react', 'react-dom/client', 'react-dom', 'react/jsx-runtime'].includes(s)) return require.resolve(s);
          },
          load(id) {
            if (id.startsWith('\0fixture:')) return mocks[id.slice(9)];
          },
        },
      ],
    });
    const output = await bundle.generate({ format: 'iife' });
    await bundle.close();
    return { dir, output, browser: await chromium.launch({ headless: true }) };
  })());

for (const width of [1366, 390])
  test(`Fix 344: Manufacturing screen, unbuild preview needs no reason, saving and reversing do (${width})`, { skip: BROWSER_SKIP, timeout: 180000 }, async () => {
    const { output, browser } = await setup();
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) => r.abort());
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>');
    await page.addScriptTag({ content: output.output[0].code });
    await page.getByRole('heading', { name: 'Manufacturing' }).waitFor();
    // choose Unbuild with the source build, no reason typed
    await page.getByLabel('Action').selectOption('UNBUILD');
    await page.getByLabel('Approved assembly / bill of materials').selectOption('bom1');
    await page.getByLabel('Source build').selectOption('b1');
    await page.getByRole('button', { name: 'Check availability & cost' }).click();
    await page.getByText('Maximum buildable').waitFor();
    const sent = await page.evaluate(() => window.__mfg.previews.at(-1));
    assert.equal(sent.kind, 'UNBUILD');
    assert.equal(sent.reason, '', 'the preview is asked for without a reason');
    assert.equal(await page.getByRole('alert').count(), 0, 'no error is shown for the preview');
    // posting without a reason shows the server's plain refusal and posts nothing
    await page.getByRole('button', { name: 'Post unbuild' }).click();
    await page.getByRole('dialog', { name: 'Confirm manufacturing posting' }).getByRole('button', { name: 'Confirm' }).click();
    // Fix 345: the dialog stays open and shows the refusal inside it
    const postDialog = page.getByRole('dialog', { name: 'Confirm manufacturing posting' });
    await postDialog.getByText('Enter the reason for unbuilding').waitFor();
    await postDialog.getByRole('button', { name: 'Cancel' }).click();
    // with a reason the same post goes through
    await page.getByLabel('Reason / notes').fill('Recover parts');
    await page.getByRole('button', { name: 'Post unbuild' }).click();
    await page.getByRole('dialog', { name: 'Confirm manufacturing posting' }).getByRole('button', { name: 'Confirm' }).click();
    await page.getByText('ASB-2 posted').waitFor();
    // reverse needs a reason too
    await page.getByRole('button', { name: 'Reverse', exact: true }).first().click();
    const revDialog = page.getByRole('dialog', { name: 'Reverse manufacturing' });
    await revDialog.getByRole('button', { name: 'Confirm' }).click();
    // Fix 345: the refusal shows inside the same dialog, which stays open
    await revDialog.getByText('Enter the correction reason').waitFor();
    await revDialog.locator('textarea').fill('Wrong build');
    await page.getByRole('dialog', { name: 'Reverse manufacturing' }).getByRole('button', { name: 'Confirm' }).click();
    await page.getByText('Operation reversed').waitFor();
    assert.deepEqual(errors, []);
    // no sideways page scroll on the phone width
    if (width === 390) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 392));
    await page.close();
  });
