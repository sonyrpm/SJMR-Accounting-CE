// Fix 926: the real Settings page in a real browser: the currency symbol, the company currency, the UAE TRN note, one choice for negative stock,
// the financial year start, number boxes, a card with its own Save button, and a user who may only look. The server is a stub.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { settingsRouterStub } from './settings-router-stub.mjs';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const REAL = new Set(['@/components/ui', '@/components/setting-row', '@/components/settings-workspace', '@/components/number-box', '@/components/currency-fields', '@/components/currency-mark', '@/components/money', '@/components/round-off-panel', '@/components/auto-save', '@/components/scope-card', '@/components/phone-list']);
const own = {
  '@/lib/use-app': `import {useState} from 'react';const db=window.__db;export function useApp(){const[s,set]=useState({...db});return {settings:s,staff:{role:window.__edit===false?'ACCOUNTANT':'ADMIN'},loading:false,can:(m,a)=>window.__edit!==false||a==='view',refresh:async()=>{set({...db});}};}`,
  '@/lib/server/masters': `export const saveSettings=async({data})=>{const{_base,...d}=data;(window.__calls=window.__calls||[]).push(d);await new Promise((r)=>setTimeout(r,60));Object.assign(window.__db,d);return {ok:true};};export const listAudit=async()=>({events:[]});`,
  '@tanstack/react-router': settingsRouterStub,
  '@/lib/module-flags': `export const moduleInLicence=()=>true;export const isModuleEnabled=()=>true;export const licensedCountries=()=>['AE'];`,
  '@/components/confirm-dialog': `export const confirmChoice=async(m)=>{(window.__asked=window.__asked||[]).push(m);return window.__yes!==false;};`,
  '@/lib/folder-check': `export const savingFolderProblem=async(kind,folder)=>folder==='Z'?'The main PC cannot save in "Z".':'';`,
};
const namesOf = (file) => [...new Set([...fs.readFileSync(file, 'utf8').matchAll(/^export (?:async )?(?:const|function|class) (\w+)/gm)].map((m) => m[1]))];
const fileOf = (s) => ['.ts', '.tsx'].map((e) => path.join(root, 'src', s.slice(2) + e)).find((x) => fs.existsSync(x));

test('Fix 926: Settings page', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix926-s-'));
  let browser;
  try {
    const entry = path.join(dir, 'entry.tsx');
    fs.writeFileSync(entry, `import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{Route}from ${JSON.stringify(path.join(root, 'src/routes/_authed/settings.tsx'))};import{answerDiscard,discardAsk,subscribeDiscard}from'@/lib/unsaved';
const P=Route.component;function Ask(){const[on,set]=useState(false);useEffect(()=>{const stop=subscribeDiscard(()=>set(Boolean(discardAsk())));return()=>{stop();};},[]);return on?<div role="dialog"><button onClick={()=>answerDiscard(false)}>Stay</button><button onClick={()=>answerDiscard(true)}>Discard</button></div>:null;}
createRoot(document.getElementById('app')).render(<QueryClientProvider client={new QueryClient()}><P/><Ask/></QueryClientProvider>);`);
    const { rolldown } = await import('rolldown');
    const bundle = await rolldown({
      input: entry, platform: 'browser', cwd: root, logLevel: 'silent', resolve: { alias: { '@': path.join(root, 'src') } }, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [{
        name: 'stubs',
        resolveId(s) {
          if (own[s]) return '\0own:' + s;
          if ((s.startsWith('@/lib/server/') || s.startsWith('@/components/')) && !REAL.has(s)) return '\0auto:' + s;
          if (['react', 'react/jsx-runtime', 'react-dom/client', '@tanstack/react-query'].includes(s)) return require.resolve(s);
        },
        load(id) {
          if (id.startsWith('\0own:')) {
            const s = id.slice(5);
            if (!s.startsWith('@/')) return own[s];
            return own[s] + namesOf(fileOf(s)).filter((n) => !new RegExp(`export (const|function) ${n}\\b`).test(own[s])).map((n) => `export const ${n}=()=>null;`).join('');
          }
          if (id.startsWith('\0auto:')) {
            const s = id.slice(6);
            return namesOf(fileOf(s)).map((n) => `export const ${n}=${s.includes('/server/') ? 'async()=>[]' : '()=>null'};`).join('');
          }
        },
      }],
    });
    const code = (await bundle.generate({ format: 'iife' })).output[0].code;
    await bundle.close();
    browser = await chromium.launch({ headless: true });
    const open = async (hash, { edit = true, db = {} } = {}) => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 1400 } });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.route('http://sjmr.test/**', (r) => {
        const p = new URL(r.request().url()).pathname;
        return r.fulfill(p === '/' ? { contentType: 'text/html', body: '<!doctype html><div id="app"></div>' } : p === '/sjmr-desktop.json' ? { contentType: 'application/json', body: '{"installed":true}' } : { status: 404, body: '{}' });
      });
      await page.goto('http://sjmr.test/');
      await page.evaluate(([h, e, d]) => { window.__hash = h; window.__edit = e; window.__db = { tax_regime: 'AE', country_code: 'AE', company_name: 'Al Noor', currency: 'AED', currency_symbol: '/dirham.svg', vat_trn: '100000000000003', negative_stock_warn: true, negative_stock_block: false, job_work_enabled: true, job_settings: '', fy_start: '', round_off_policy: '', backup_folder: '', ...d }; }, [hash, edit, db]);
      await page.addScriptTag({ content: code });
      await page.locator('h1').first().waitFor();
      page.calls = () => page.evaluate(() => window.__calls || []);
      page.saved = (n) => page.waitForFunction((x) => (window.__calls || []).length === x, n);
      return page;
    };

    await t.test('a symbol is only a symbol; the company currency has its own field and asks first', async () => {
      const page = await open('currency');
      await page.locator('button[aria-haspopup="listbox"]').click();
      await page.getByRole('option', { name: '$', exact: true }).first().click();
      await page.locator('[data-symbol-warning]').getByText('stays in UAE Dirham').waitFor();
      await page.saved(1);
      assert.deepEqual(await page.calls(), [{ currency_symbol: 'text:$' }], 'the company currency is untouched');
      await page.evaluate(() => { window.__yes = false; });
      await page.getByLabel('Company currency').selectOption('USD');
      await page.waitForFunction(() => window.__asked?.length === 1);
      assert.equal((await page.calls()).length, 1, 'No = nothing is saved');
      assert.equal(await page.getByLabel('Company currency').inputValue(), 'AED');
      await page.evaluate(() => { window.__yes = true; });
      await page.getByLabel('Company currency').selectOption('USD');
      await page.saved(2);
      assert.deepEqual((await page.calls())[1], { currency: 'USD' });
      await page.locator('[data-currency-warning]').getByText('choose AED').waitFor();
      // the TRN note
      await page.locator('aside nav').getByRole('button', { name: 'Company profile' }).click();
      await page.locator('#company-tax-number').waitFor();
      assert.equal(await page.locator('[data-trn-warning]').count(), 0);
      await page.locator('#company-tax-number').fill('12345');
      await page.locator('[data-trn-warning]').getByText('15 digits').waitFor();
      assert.deepEqual(page.errors, []);
      await page.close();
    });

    await t.test('negative stock is one choice and saves at once', async () => {
      const page = await open('inventory', { db: { negative_stock_block: true } });
      const group = page.getByRole('radiogroup', { name: 'When stock would go below zero' });
      assert.equal(await group.getByRole('radio', { name: 'Block' }).getAttribute('aria-checked'), 'true');
      await group.getByRole('radio', { name: 'Warn' }).click();
      await page.saved(1);
      await group.getByRole('radio', { name: 'Off' }).click();
      await page.saved(2);
      assert.deepEqual(await page.calls(), [{ negative_stock_block: false }, { negative_stock_warn: false }]);
      await page.close();
    });

    await t.test('financial year start can be corrected; job numbers can be cleared and typed; a wrong folder is refused', async () => {
      const page = await open('currency');
      await page.getByLabel('Financial year starts in').selectOption('4');
      await page.saved(1);
      assert.match((await page.calls())[0].fy_start, /^\d{4}-04-01$/);
      await page.close();

      const jobs = await open('jobs');
      const box = jobs.getByLabel('Maximum billing %');
      await box.click();
      await jobs.keyboard.press('Control+A');
      await jobs.keyboard.press('Backspace');
      assert.equal(await box.inputValue(), '', 'the box stays empty while typing');
      await jobs.keyboard.type('80');
      await jobs.keyboard.press('Tab');
      await jobs.saved(1);
      assert.equal(JSON.parse((await jobs.calls())[0].job_settings).maxBillingPct, 80);
      assert.equal(await box.inputValue(), '80');
      await jobs.close();

      const folder = await open('pdf');
      await folder.getByLabel('PDF_SJMR parent folder').fill('Z');
      await folder.keyboard.press('Tab');
      await folder.locator('[data-save-error]').getByText('cannot save in').waitFor();
      assert.equal((await folder.calls()).length, 0);
      assert.equal(await folder.getByLabel('PDF_SJMR parent folder').inputValue(), 'Z', 'the text stays, to correct it');
      await folder.close();
    });

    await t.test('another page is opened: Round off is saved first; a refused value asks', async () => {
      const page = await open('tax');
      const nav = page.locator('aside nav');
      await page.getByLabel('Maximum manual amount').fill('0.77');
      await nav.getByRole('button', { name: 'Company profile' }).click();
      await page.getByRole('heading', { name: 'Company profile' }).waitFor();
      assert.equal(JSON.parse((await page.calls())[0].round_off_policy).maxManual, 0.77);
      await nav.getByRole('button', { name: 'Tax', exact: true }).click();
      await page.getByLabel('Maximum manual amount').fill('7');
      await nav.getByRole('button', { name: 'Company profile' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Stay' }).click();
      assert.equal(await page.getByLabel('Maximum manual amount').inputValue(), '7', 'Stay keeps the page and the typed value');
      await page.locator('[data-save-error]').getByText('cannot exceed 1.00').waitFor();
      await nav.getByRole('button', { name: 'Company profile' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();
      await page.getByRole('heading', { name: 'Company profile' }).waitFor();
      assert.deepEqual(page.errors, []);
      await page.close();
    });

    await t.test('a user who may only look sees it, and the boxes are locked', async () => {
      for (const section of ['company', 'sales', 'inventory', 'jobs', 'numbering', 'design', 'pdf', 'currency']) {
        const page = await open(section, { edit: false });
        await page.getByText('You can see these settings but not change them').waitFor();
        const open_ = await page.locator('[data-settings-workspace] :is(input:not([type=search]), select, textarea, [role=switch], [role=radio])').evaluateAll((all) => all.filter((e) => !e.disabled && !e.readOnly && !e.closest('fieldset:disabled')).length);
        assert.equal(open_, 0, section);
        await page.close();
      }
      const page = await open('design', { edit: false });
      await page.locator('fieldset').getByRole('link', { name: 'Tax', exact: true }).click();
      await page.getByRole('heading', { name: 'Tax', exact: true }).waitFor();
      await page.close();
    });
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
