// Fix 927: the real settings pages in a real browser: everything saves by itself, shows "Saved" with Undo, and keeps a refused text with its reason.
// The server is a stub that remembers what it got (window.__calls).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { settingsRouterStub } from './settings-router-stub.mjs';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.SJMR_SHOTS, CSS = process.env.SJMR_CSS ? fs.readFileSync(process.env.SJMR_CSS, 'utf8') : ''; // SJMR_CSS = the built stylesheet, only for pictures
const REAL = new Set(['start-number-box', 'ui', 'auto-save', 'setting-row', 'settings-workspace', 'number-box', 'currency-fields', 'currency-mark', 'money', 'round-off-panel', 'adjust-defaults-card', 'report-design-settings', 'small-balance-card', 'scope-card', 'display-settings', 'load-limit-card', 'backup-folder-card', 'phone-list', 'staff-benefit-settings'].map((n) => '@/components/' + n));
const log = `const say=async(name,d,ms=30)=>{(window.__calls=window.__calls||[]).push([name,JSON.parse(JSON.stringify(d))]);await new Promise((r)=>setTimeout(r,window.__slow||ms));if(window.__down)throw new Error('The main PC did not answer.');};`;
const own = {
  '@/lib/use-app': `import {useCallback,useEffect,useState} from 'react';const all=new Set();export function useApp(){const[s,set]=useState({...window.__db});useEffect(()=>{all.add(set);return()=>all.delete(set);},[]);const refresh=useCallback(async()=>{for(const f of all)f({...window.__db});return {isError:false,data:{settings:{...window.__db}}};},[]);return {settings:s,staff:{role:'ADMIN',name:'Admin'},loading:false,can:()=>true,refresh};}`,
  '@/lib/server/masters': `${log}export const saveSettings=async({data})=>{const{_base,...d}=data;await say('settings',d);if(d.vat_trn==='12345')throw new Error('The TRN needs 15 digits.');if(d.numbering_mode==='YEARLY'&&!String(d.invoice_prefix??window.__db.invoice_prefix).includes('{FY}'))throw new Error('Yearly numbering needs {FY} in the invoice prefix.');if(typeof d.phone==='string')d.phone=d.phone.trim();Object.assign(window.__db,d);return {ok:true};};export const listAudit=async()=>({events:[]});`,
  '@/lib/server/inventory-adjust': `${log}export const getAdjustDefaults=async()=>({prefix:window.__adj||'ADJ-',next:4,accounts:{},purposes:[]});export const saveAdjustDefaults=async({data})=>{await say('adjust',data);window.__adj=data.prefix;};`,
  '@/lib/server/dashboard': `${log}import {SYSTEM_DASHBOARD} from '@/lib/dashboard-layout';export const getDashboardLayout=async()=>({layout:window.__dash||SYSTEM_DASHBOARD,lockLayout:false});export const saveDashboardLayout=async({data})=>{await say('dashboard-'+data.scope,data.layout);window.__dash=data.layout;return {layout:data.layout};};`,
  '@/lib/server/doc-numbers': `import {DOC_SEQUENCES,resolvePrefix} from '@/lib/doc-sequence';export const previewDocumentNumbers=async({data})=>({rows:DOC_SEQUENCES.map((s)=>{const d=data.drafts.find((x)=>x.kind===s.kind),prefix=resolvePrefix(d.prefix||s.defaultPrefix,'2026-12-27',''),last=s.kind==='invoice'&&prefix==='2026/'?85:0;return{kind:s.kind,next:prefix+(last+1),warning:'',prefix,last,lastNo:last?prefix+last:''};})});`,
  '@tanstack/react-router': settingsRouterStub,
  '@/lib/module-flags': `export const moduleInLicence=()=>true;export const isModuleEnabled=()=>true;export const licensedCountries=()=>['AE'];`,
  '@/components/confirm-dialog': `export const confirmChoice=async(m)=>{(window.__asked=window.__asked||[]).push(m);return window.__yes!==false;};`,
  '@/lib/folder-check': `export const savingFolderProblem=async(kind,folder)=>folder==='Z'?'The main PC cannot save in Z.':'';`,
  '@/lib/server/user-prefs': `${log}export const saveMyPreferences=async({data})=>{await say('mine',data.patch);window.__mine={...window.__mine,...data.patch};for(const k of Object.keys(window.__mine))if(window.__mine[k]===null)delete window.__mine[k];return {prefs:{...window.__mine}};};`,
};
const namesOf = (file) => [...new Set([...fs.readFileSync(file, 'utf8').matchAll(/^export (?:async )?(?:const|function|class) (\w+)/gm)].map((m) => m[1]))];
const fileOf = (s) => ['.ts', '.tsx'].map((e) => path.join(root, 'src', s.slice(2) + e)).find((x) => fs.existsSync(x));

test('Fix 927: settings save by themselves', { timeout: 150000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix927-s-'));
  let browser;
  try {
    const entry = path.join(dir, 'entry.tsx'), route = (n) => JSON.stringify(path.join(root, `src/routes/_authed/${n}.tsx`));
    fs.writeFileSync(entry, `import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';
import{Route as S}from ${route('settings')};import{Route as D}from ${route('dashboard-settings')};import{BackupFolderCard as B}from'@/components/backup-folder-card';import{answerDiscard,askDiscard,discardAsk,subscribeDiscard}from'@/lib/unsaved';
const P={settings:S,dashboard:D,folder:{component:()=><><h1>Backup</h1><B/></>}}[window.__page].component;window.leave=()=>askDiscard('leave');
function Ask(){const[on,set]=useState(false);useEffect(()=>{const stop=subscribeDiscard(()=>set(Boolean(discardAsk())));return()=>{stop();};},[]);return on?<div role="dialog"><button onClick={()=>answerDiscard(false)}>Stay</button></div>:null;}
createRoot(document.getElementById('app')).render(<QueryClientProvider client={new QueryClient()}><main><P/></main><Ask/></QueryClientProvider>);`);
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
            return own[s] + namesOf(fileOf(s)).filter((n) => !new RegExp(`(export )?(const|function) ${n}\\b`).test(own[s])).map((n) => `export const ${n}=()=>null;`).join('');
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
    let copyNote = null;
    const open = async (name, hash = '', { width = 1200, before = '' } = {}) => {
      const page = await browser.newPage({ viewport: { width, height: 1400 } });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.route('http://sjmr.test/**', async (r) => {
        const p = new URL(r.request().url()).pathname;
        if (p === '/__desktop/backup-folder-copy' && copyNote) return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, copy: copyNote }) });
        return r.fulfill(p === '/' ? { contentType: 'text/html', body: `<!doctype html><style>${CSS}</style><div id="app"></div>` } : p === '/sjmr-desktop.json' ? { contentType: 'application/json', body: '{"installed":true}' } : { status: 404, body: '{}' });
      });
      await page.goto('http://sjmr.test/');
      await page.evaluate(([n, h, b]) => {
        window.__page = n; window.__hash = h;
        window.__db = { tax_regime: 'AE', country_code: 'AE', company_name: 'Al Noor', phone: '050', address: 'Ajman', currency: 'AED', vat_trn: '100000000000003', negative_stock_warn: true, negative_stock_block: false, numbering_mode: 'CONTINUOUS', invoice_prefix: 'INV/', receipt_prefix: 'RV-', pdc_alert_days: 3, round_off_policy: '', sales_discount_enable: false, report_design: '' };
        if (b) (0, eval)(b);
      }, [name, hash, before]);
      await page.addScriptTag({ content: code });
      await page.locator('h1').first().waitFor();
      page.calls = async (kind) => (await page.evaluate(() => window.__calls || [])).filter(([k]) => !kind || k === kind).map(([, d]) => d);
      page.saved = (kind, n) => page.waitForFunction(([k, x]) => (window.__calls || []).filter(([a]) => a === k).length === x, [kind, n]);
      page.close_ = async () => { assert.deepEqual(page.errors, []); await page.close(); };
      return page;
    };
    const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name), fullPage: true });

    await t.test('company: a text saves when its box is left, with Undo; there is no Save button', async () => {
      const page = await open('settings', 'company');
      assert.equal(await page.getByRole('button', { name: /^Save/ }).count(), 0);
      const phone = page.getByLabel('Phone');
      await phone.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 55 ', { delay: 5 });
      await page.waitForTimeout(80);
      assert.equal((await page.calls()).length, 0, 'not while typing');
      // straight on in the next box: its letters are not lost while the first one is saved
      await page.evaluate(() => { window.__slow = 250; });
      await page.getByLabel('Address').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' UAE', { delay: 40 });
      await page.locator('[data-save-mark="phone"]').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.value), 'Ajman UAE');
      assert.deepEqual(await page.calls('settings'), [{ phone: '050 55 ' }]);
      assert.equal(await phone.inputValue(), '050 55', 'the value the main PC really kept');
      await page.keyboard.press('Enter');
      await page.locator('[data-save-mark="address"]').waitFor();
      await shot(page, '927-company.png');
      await page.locator('[data-save-mark="address"]').getByRole('button', { name: 'Undo' }).click();
      await page.saved('settings', 3);
      assert.deepEqual((await page.calls('settings')).slice(1), [{ address: 'Ajman UAE' }, { address: 'Ajman' }]);
      await page.close_();
    });

    await t.test('a refused value stays, says why, does not hold the others, and the page asks when it is left', async () => {
      const page = await open('settings', 'company');
      await page.locator('#company-tax-number').fill('12345');
      await page.getByLabel('Phone').fill('111');
      await page.getByLabel('Address').click();
      await page.locator('[data-save-error="vat_trn"]').getByText('The TRN needs 15 digits.').waitFor();
      await page.locator('[data-not-saved]').getByText('1 setting is not saved.').waitFor();
      await page.waitForFunction(() => window.__db.phone === '111');
      assert.equal(await page.locator('#company-tax-number').inputValue(), '12345');
      await shot(page, '927-refused.png');
      await page.evaluate(() => { window.__left = 'asked'; void window.leave().then((ok) => { window.__left = ok; }); });
      await page.getByRole('dialog').getByRole('button', { name: 'Stay' }).click();
      assert.equal(await page.evaluate(() => window.__left), false);
      await page.locator('[data-not-saved]').getByRole('button', { name: 'Use the saved value' }).click();
      assert.equal(await page.locator('#company-tax-number').inputValue(), '100000000000003');
      assert.equal(await page.evaluate(() => window.leave()), true, 'nothing waits: no question');
      // an empty company name is never saved
      await page.getByLabel('Company name', { exact: true }).fill('');
      await page.getByLabel('Phone').click();
      await page.locator('[data-save-error="company_name"]').waitFor();
      assert.equal(await page.evaluate(() => window.__db.company_name), 'Al Noor');
      await page.close_();
    });

    await t.test('no answer from the main PC: the text stays and Try again saves it; leaving saves what was typed last', async () => {
      const page = await open('settings', 'company');
      await page.evaluate(() => { window.__down = true; });
      await page.getByLabel('Phone').fill('777');
      await page.getByLabel('Address').click();
      await page.locator('[data-not-saved]').getByText('did not answer').waitFor();
      await page.evaluate(() => { window.__down = false; });
      await page.locator('[data-not-saved]').getByRole('button', { name: 'Try again' }).click();
      await page.waitForFunction(() => window.__db.phone === '777');
      await page.getByLabel('Phone').fill('888');
      assert.equal(await page.evaluate(() => window.leave()), true);
      assert.equal(await page.evaluate(() => window.__db.phone), '888');
      await page.close_();
    });

    await t.test('numbers: a list at once; Yearly waits for {FY} in the prefix and both are saved together', async () => {
      const page = await open('settings', 'numbering');
      await page.getByLabel('Customer numbering').selectOption('manual');
      await page.saved('settings', 1);
      assert.deepEqual((await page.calls())[0], { customer_numbering: 'manual' });
      await page.getByRole('radio', { name: /Yearly/ }).check();
      await page.locator('[data-save-error="numbering_mode"]').getByText('{FY}').waitFor();
      assert.equal(await page.getByRole('radio', { name: /Yearly/ }).isChecked(), true, 'the choice stays while the prefix is changed');
      await page.getByLabel('Sales invoice prefix').fill('INV/{FY}/');
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => window.__db.numbering_mode === 'YEARLY' && window.__db.invoice_prefix === 'INV/{FY}/');
      assert.equal(await page.locator('[data-not-saved]').count(), 0);
      await page.close_();
    });

    await t.test('Fix 929: a start number is saved when its box is left; a used number is refused on the spot; another prefix has its own', async () => {
      const page = await open('settings', 'numbering');
      const prefix = page.getByLabel('Sales invoice prefix'), start = page.getByLabel('Start number, sales invoice');
      await prefix.fill('2026/');
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => window.__db.invoice_prefix === '2026/');
      await page.waitForFunction(() => document.querySelector('[data-series="invoice"]').textContent.includes('2026/86'));
      const before = (await page.calls('settings')).length;
      await start.fill('80');
      await page.locator('[data-series="invoice"] [role=alert]').getByText('2026/85 is already used, so the start number must be 86 or higher.').waitFor();
      await start.press('Enter');
      await page.waitForTimeout(80);
      assert.equal((await page.calls('settings')).length, before, 'nothing is saved');
      await start.fill('501');
      await start.press('Tab');
      await page.saved('settings', before + 1);
      const key = JSON.stringify(['invoice', '2026/']);
      assert.deepEqual((await page.calls('settings')).at(-1), { doc_number_starts: JSON.stringify({ [key]: 501 }) });
      await shot(page, '929-start.png');
      await prefix.fill('SI-');
      await page.waitForFunction(() => document.querySelector('[aria-label="Start number, sales invoice"]').value === '');
      await prefix.fill('2026/');
      assert.equal(await start.inputValue(), '501');
      await start.fill('');
      await page.getByLabel('Proforma prefix').click();
      await page.waitForFunction(() => window.__db.doc_number_starts === '{}');
      await page.close_();
    });

    await t.test('Fix 934: credit limit card: the parts below work only with Warn or Stop', async () => {
      const page = await open('settings', 'sales');
      const card = page.locator('[data-credit-card]'), overdue = card.getByRole('switch', { name: 'Also check overdue invoices' }), days = card.getByLabel('Days past the due date');
      assert.equal(await card.getByRole('radio', { name: 'Only show' }).getAttribute('aria-checked'), 'true');
      assert.equal(await overdue.isDisabled(), true);
      await card.getByRole('radio', { name: 'Stop' }).click();
      await page.saved('settings', 1);
      await card.getByRole('link', { name: 'Users & access' }).waitFor();
      assert.equal(await days.isDisabled(), true);
      await overdue.click();
      await page.saved('settings', 2);
      assert.equal(await days.inputValue(), '60');
      await days.fill('45');
      await page.keyboard.press('Tab');
      await page.saved('settings', 3);
      await card.getByRole('switch', { name: 'Count cheques that are not cleared yet' }).click();
      await page.saved('settings', 4);
      assert.deepEqual(await page.calls('settings'), [{ credit_limit_rule: 'STOP' }, { credit_overdue_on: true }, { credit_overdue_days: 45 }, { credit_count_cheques: true }]);
      await shot(page, '934-settings.png');
      await page.close_();
    });

    await t.test('Fix 935: bank reconciliation card: off at the start, the other two work only while it is on', async () => {
      const page = await open('settings', 'sales');
      const card = page.locator('[data-bank-card]'), sw = (name) => card.getByRole('switch', { name }), days = card.getByLabel('Days between the dates');
      assert.deepEqual([await sw('Use bank reconciliation').getAttribute('aria-checked'), await sw('Tick equal lines by itself').isDisabled(), await sw('Protect finished entries').isDisabled(), await days.isDisabled(), await days.inputValue()], ['false', true, true, true, '5']);
      await sw('Use bank reconciliation').click();
      await page.saved('settings', 1);
      await days.fill('3');
      await page.keyboard.press('Tab');
      await page.saved('settings', 2);
      await sw('Tick equal lines by itself').click();
      await page.saved('settings', 3);
      await sw('Protect finished entries').click();
      await page.saved('settings', 4);
      assert.deepEqual(await page.calls('settings'), [{ bank_recon_on: true }, { bank_auto_days: 3 }, { bank_auto_on: false }, { bank_protect_on: false }]);
      await shot(page, '935-settings.png');
      await page.close_();
    });

    await t.test('Fix 936: regular customers card and the leave & gratuity page: off at the start, the boxes wait for their switch', async () => {
      let page = await open('settings', 'sales');
      const card = page.locator('[data-regular-card]'), sw = (name) => card.getByRole('switch', { name, exact: true }), first = card.getByLabel('Days after the due date'), text = card.getByLabel('Text of the reminder');
      assert.deepEqual([await sw('Price lists').getAttribute('aria-checked'), await sw('Repeating invoices').getAttribute('aria-checked'), await sw('Payment reminders').getAttribute('aria-checked'), await first.isDisabled(), await first.inputValue(), await text.isDisabled()], ['false', 'false', 'false', true, '3', true]);
      let n = 0;
      for (const name of ['Price lists', 'Repeating invoices', 'Payment reminders']) { await sw(name).click(); await page.saved('settings', ++n); }
      await first.fill('0'); await page.keyboard.press('Tab'); await page.saved('settings', ++n);
      await text.fill('Dear {customer}, {total}'); await page.keyboard.press('Tab'); await page.saved('settings', ++n);
      assert.deepEqual(await page.calls('settings'), [{ price_lists_on: true }, { repeat_invoices_on: true }, { reminders_on: true }, { reminder_first_days: 0 }, { reminder_text: 'Dear {customer}, {total}' }]);
      assert.equal(n, 5);
      await shot(page, '936-settings.png');
      await page.close_();
      page = await open('settings', 'staff');
      const staff = page.locator('[data-staff-card]'), days = staff.getByLabel('Leave days a year');
      assert.deepEqual([await days.isDisabled(), await days.inputValue(), await staff.getByLabel('Days a year in the first years').inputValue()], [true, '30', '21']);
      await staff.getByRole('switch', { name: 'Use leave and gratuity' }).click(); await page.saved('settings', 1);
      await days.fill('22'); await page.keyboard.press('Tab'); await page.saved('settings', 2);
      await staff.getByText('With allowances').first().click(); await page.saved('settings', 3);
      const calls = await page.calls('settings');
      assert.deepEqual(calls[0], { staff_benefits_on: true });
      assert.equal(JSON.parse(calls[1].staff_benefits).leaveDays, 22);
      assert.deepEqual([JSON.parse(calls[2].staff_benefits).leaveDays, JSON.parse(calls[2].staff_benefits).leavePay], [22, 'FULL']);
      await shot(page, '936-settings-staff.png');
      await page.close_();
    });

    await t.test('sales and stock: switches, an emptied number box, and the stock adjustment prefix', async () => {
      const page = await open('settings', 'sales');
      await page.getByRole('switch', { name: 'Sales discount enable' }).click();
      await page.locator('[data-save-mark="sales_discount_enable"]').waitFor();
      await page.getByLabel('PDC due-soon days').fill('');
      await page.keyboard.press('Tab');
      await page.waitForTimeout(100);
      assert.equal(await page.getByLabel('PDC due-soon days').inputValue(), '3');
      assert.equal((await page.calls('settings')).length, 1);
      await page.close_();
      const stock = await open('settings', 'inventory');
      await stock.getByRole('radio', { name: 'Block' }).click();
      await stock.saved('settings', 1);
      assert.deepEqual(await stock.calls('settings'), [{ negative_stock_block: true }]);
      await stock.locator('[data-save-mark="stock_rule"]').getByRole('button', { name: 'Undo' }).click();
      await stock.saved('settings', 2);
      assert.equal(await stock.getByRole('radio', { name: 'Warn' }).getAttribute('aria-checked'), 'true');
      await stock.getByLabel('Number prefix').fill('');
      await stock.keyboard.press('Tab');
      await stock.getByText('Not saved: the prefix is empty. ADJ- is still in use.').waitFor();
      await stock.getByLabel('Number prefix').fill('SA-');
      await stock.keyboard.press('Tab');
      await stock.saved('adjust', 1);
      assert.equal((await stock.calls('adjust'))[0].prefix, 'SA-');
      await stock.close_();
    });

    await t.test('the cards that had their own Save button', async () => {
      const tax = await open('settings', 'tax');
      await tax.getByLabel('Enable round off').click();
      await tax.saved('settings', 1);
      const was = JSON.parse((await tax.calls('settings'))[0].round_off_policy);
      await tax.getByLabel('Maximum manual amount').fill('0.77');
      await tax.keyboard.press('Tab');
      await tax.saved('settings', 2);
      const now = JSON.parse((await tax.calls('settings'))[1].round_off_policy);
      assert.deepEqual([now.maxManual, now.master], [0.77, was.master]);
      assert.equal(await tax.getByRole('button', { name: /^Save/ }).count(), 0);
      await tax.close_();

    });

    await t.test('Fix 928: Display says who a setting is for: this PC, only me, the whole company', async () => {
      const page = await open('settings', 'my-prefs'); // the old link of "My Preferences"
      await page.locator('#settings-section-title', { hasText: 'Display' }).waitFor();
      assert.deepEqual(await page.locator('[data-scope]').allInnerTexts(), ['This PC only', 'Only me', 'Whole company']);
      const mine = page.locator('[data-my-preferences]');
      await mine.locator('[data-pref="ui_new_window_browser"]').getByRole('radio', { name: 'On' }).click();
      await page.saved('mine', 1);
      await mine.getByLabel('Save button waits, my choice in seconds').fill('99');
      await page.keyboard.press('Tab');
      await mine.locator('[data-save-error="ui_save_delay_sec"]').getByText('1 to 60 seconds').waitFor();
      await mine.getByLabel('Save button waits, my choice in seconds').fill('5');
      await page.keyboard.press('Tab');
      await page.saved('mine', 2);
      await mine.locator('[data-pref="ui_new_window_browser"]').getByRole('radio', { name: 'As company' }).click();
      await page.saved('mine', 3);
      assert.deepEqual(await page.calls('mine'), [{ ui_new_window_browser: true }, { ui_save_delay_sec: 5 }, { ui_new_window_browser: null }]);
      assert.deepEqual(await page.calls('settings'), [], 'my choice never writes the company setting');
      await page.getByRole('switch', { name: 'Open documents in a new window, whole company' }).first().click();
      await page.saved('settings', 1);
      assert.deepEqual(await page.calls('settings'), [{ ui_new_window_browser: true }]);
      // The limits before a report starts are a choice of this computer, saved at once.
      const memory = page.getByLabel('Memory limit for reports and PDF', { exact: true });
      assert.equal(await memory.inputValue(), '95');
      await memory.selectOption('0');
      await page.getByText('Saved on this computer.').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('sjmr.load-limits')), '{"memory":0}');
      await memory.selectOption('95');
      assert.equal(await page.evaluate(() => localStorage.getItem('sjmr.load-limits')), null);
      await page.getByRole('button', { name: 'Check now' }).click();
      await page.getByText('This device cannot be measured').waitFor();
      await shot(page, '928-display.png');
      await page.close_();
    });

    await t.test('Fix 928: the overview, the way back, the search and old links', async () => {
      const page = await open('settings');
      assert.deepEqual(await page.locator('[data-settings-home] section > h2').allInnerTexts(), ['Company', 'Sales & stock', 'Documents & print', 'People', 'PC & backup', 'My settings']);
      await page.locator('[data-settings-home]').getByRole('button', { name: /^Stock & items/ }).click();
      await page.locator('#settings-section-title', { hasText: 'Stock & items' }).waitFor();
      assert.equal(await page.locator('aside [aria-current=page]').innerText(), 'Stock & items');
      await page.locator('[aria-label="Settings path"]').getByRole('link', { name: 'Sales & stock', exact: true }).click();
      await page.getByRole('heading', { name: 'Sales & stock', exact: true }).waitFor();
      await page.getByLabel('Find a setting').fill('hi-sec');
      await page.locator('[data-settings-search-results]').getByText('Hi-Sec PIN and sign-in rules').click();
      assert.equal(await page.evaluate(() => window.__went.at(-1)), '/users?tab=signin');
      await page.getByLabel('Find a setting').fill('employee prefix');
      await page.locator('[data-settings-search-results]').getByText('Numbers & prefixes').click();
      await page.locator('#settings-section-title', { hasText: 'Numbers & prefixes' }).waitFor();
      await page.close_();
      const old = await open('settings', 'numbering/financial-year-start');
      await old.locator('#settings-section-title', { hasText: 'Currency & financial year' }).waitFor();
      await old.close_();
      const away = await open('settings', 'backup-folder/backup-folder');
      assert.equal(await away.evaluate(() => window.__went.at(-1)), '/backup#backup-folder');
      await away.close_();
      const phone = await open('settings', '', { width: 390 });
      await phone.getByRole('navigation', { name: 'Settings groups' }).getByText('PC & backup').click();
      await phone.getByRole('heading', { name: 'PC & backup' }).waitFor();
      await phone.getByRole('link', { name: 'Back to Settings' }).click();
      await phone.getByRole('navigation', { name: 'Settings groups' }).waitFor();
      assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await phone.close_();
    });

    await t.test('Fix 928: the backup folder stands on the Backup page: a wrong folder is refused, a right one is saved', async () => {
      const page = await open('folder');
      const box = page.getByLabel('Where the main PC saves the backups of this company');
      await box.fill('Z');
      await page.keyboard.press('Tab');
      await page.locator('[data-save-error="backup_folder"]').getByText('cannot save in Z').waitFor();
      assert.equal((await page.calls()).length, 0);
      await box.fill('D:/Backups');
      await page.keyboard.press('Tab');
      await page.saved('settings', 1);
      assert.deepEqual(await page.calls('settings'), [{ backup_folder: 'D:/Backups' }]);
      await page.close_();
    });

    await t.test('CE Fix 8: the help for a cloud folder names the backup password and warns about the live books', async () => {
      for (const width of [1100, 390]) {
        const page = await open('folder', '', { width });
        const help = page.locator('[data-cloud-folder-help]');
        assert.equal(await help.getByText('Set a backup password first').isVisible(), false);
        await help.getByText('Keep the backups in Google Drive, OneDrive or Dropbox').click();
        await help.getByText('Set a backup password first').waitFor();
        await help.getByText('Never put the program, the live books or the safety copies in a cloud folder.').waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await shot(page, `ce8-folder-${width}.png`);
        assert.equal((await page.calls()).length, 0);
        await page.close_();
      }
    });

    await t.test('CE Fix 9: the backup folder says how the last copy went, and reads it again after a backup', async () => {
      copyNote = { at: '2026-12-31T05:12:00.000Z', ok: true, error: '', lastOkAt: '2026-12-31T05:12:00.000Z' };
      for (const width of [1100, 390]) {
        const page = await open('folder', '', { width });
        const line = page.locator('[data-folder-copy]');
        await line.getByText('Last backup saved in this folder: ').waitFor();
        copyNote = { ...copyNote, at: '2026-12-31T09:30:00.000Z', ok: false, error: 'The backup folder cannot be reached.' };
        await page.evaluate(() => window.dispatchEvent(new Event('sjmr-backup-copy')));
        await page.locator('[data-folder-copy="failed"]').waitFor();
        assert.match(await line.innerText(), /^The last backup \(.+\) was not saved in this folder\. The backup folder cannot be reached\. Last one in this folder: .+\.$/);
        assert.match(await line.getAttribute('class'), /text-danger/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await shot(page, `folder-copy-${width}.png`);
        copyNote = { ...copyNote, ok: true };
        await page.close_();
      }
      copyNote = null;
      const none = await open('folder');
      await none.waitForTimeout(80);
      assert.equal(await none.locator('[data-folder-copy]').count(), 0);
      await none.close_();
    });

    await t.test('report design: a click at once, a text when left, standard design asks, Undo brings it back', async () => {
      const page = await open('settings', 'report-design');
      await page.getByRole('button', { name: 'Accent #1f4e8c' }).click();
      await page.saved('settings', 1);
      assert.equal(JSON.parse((await page.calls('settings'))[0].report_design).look.accent, '#1f4e8c');
      await page.getByLabel('Footer text').fill('My footer');
      await page.waitForTimeout(80);
      assert.equal((await page.calls('settings')).length, 1);
      await page.keyboard.press('Tab');
      await page.saved('settings', 2);
      await page.getByRole('button', { name: 'Standard design' }).click();
      await page.saved('settings', 3);
      assert.equal((await page.evaluate(() => window.__asked)).length, 1);
      await page.getByLabel('Footer text').and(page.locator(':not([value="My footer"])')).waitFor();
      await page.locator('[data-save-note]').getByRole('button', { name: 'Undo' }).click();
      await page.saved('settings', 4);
      assert.equal(JSON.parse((await page.calls('settings'))[3].report_design).footer.text, 'My footer');
      await shot(page, '927-report.png');
      await page.close_();
    });

    await t.test('dashboard: your own layout saves by itself; the company default keeps its button and asks when it is left', async () => {
      const page = await open('dashboard');
      await page.getByRole('button', { name: 'Header', exact: true }).click();
      await page.getByLabel('Dashboard title').fill('Morning');
      await page.keyboard.press('Tab');
      await page.saved('dashboard-user', 1);
      assert.equal((await page.calls('dashboard-user'))[0].title, 'Morning');
      await page.getByRole('button', { name: 'Admin', exact: true }).click();
      await page.getByLabel('Lock layout for non-admin users').click();
      await page.waitForTimeout(80);
      assert.equal((await page.calls()).length, 1, 'the company default is not saved by itself');
      await page.getByRole('button', { name: 'Footer', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Stay' }).click();
      await page.getByRole('button', { name: 'Save company default' }).click();
      await page.saved('dashboard-admin', 1);
      await page.getByRole('button', { name: 'Footer', exact: true }).click();
      await page.getByLabel('Footer note').waitFor();
      await page.close_();
    });

    await t.test('on a phone nothing runs off the screen', async () => {
      const page = await open('settings', 'company', { width: 390 });
      await page.locator('#company-tax-number').fill('12345');
      await page.getByLabel('Phone').fill('222');
      await page.getByLabel('Address').click();
      await page.locator('[data-not-saved]').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await page.close_();
    });
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
