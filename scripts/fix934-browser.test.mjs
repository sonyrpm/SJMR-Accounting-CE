// Fix 934: the credit limit question in a real browser. A real save (local-fn) is refused by a stub main PC, the real dialog asks, and the same
// save goes again with the answer. Also the settings card and the row of the invoice. SJMR_SHOTS=<folder> keeps pictures, SJMR_CSS=<file> styles them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.SJMR_SHOTS, CSS = process.env.SJMR_CSS ? fs.readFileSync(process.env.SJMR_CSS, 'utf8') : '';
const own = {
  '@/lib/server-fn-client': `export const callOnMainPc=async(name,method,data)=>{window.__calls.push(JSON.parse(JSON.stringify(data)));const a=window.__ask;const ok=data.creditLimitOk;if(a&&!(ok&&ok.key===a.key&&(a.rule==='WARN'||(a.may&&ok.reason.length>=5))))throw new Error('CREDIT_LIMIT: '+JSON.stringify(a));return {handled:true,value:{id:'x'}};};`,
  '@/lib/server/bank-recon': `export const allowBankChange=async()=>{};`,
  '@/lib/local-session': `export const peekLocalUserId=()=>'u1';`,
  '@/lib/local-backup': `export const scheduleFolderBackup=()=>{};`,
  '@/lib/super-admin-security': `export const assertSuperAdminSession=async()=>{};`,
  '@/lib/books-changed': `export const announceBooksChanged=()=>{};`,
  '@/lib/books-changed-client': `export const useBooksChangedTick=()=>0;`,
  '@/lib/server/sale-facts': `export const saleFacts=async()=>({party:null,items:{}});`,
  '@/lib/doc-window': `export const openAppPath=async(...a)=>{window.__opened.push(a);return '';};`,
  '@/lib/use-app': `export const useApp=()=>({settings:{}});`,
};
const FIGURES = { balance: 9300, cheques: 0, adds: 2100, after: 11400, limit: 10000, over: 1400 };
const ask = (x) => ({ key: 'k1', rule: 'WARN', may: true, customerId: 'c 1', name: 'Bright Star Cafe', figures: FIGURES, overLimit: true, overdue: null, receipts: true, ...x });

test('Fix 934: the credit limit question', { timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix934-b-'));
  let browser;
  try {
    const entry = path.join(dir, 'entry.tsx');
    fs.writeFileSync(entry, `import React from 'react';import{createRoot}from'react-dom/client';import{createLocalFn}from'@/lib/local-fn';import{CreditLimitDialog}from'@/components/credit-limit-dialog';import{PartyRow}from'@/components/sale-facts';import{CreditBar}from'@/components/credit-bar';
window.__calls=[];window.__opened=[];
const save=createLocalFn({method:'POST',name:'sales.saveInvoice'}).handler(async()=>{throw new Error('not here');});
window.save=(data)=>{window.__done=null;save({data}).then((v)=>{window.__done={ok:v};},(e)=>{window.__done={error:e.message};});};
const F={overdue:0,overdueCount:0,oldestDays:0,limit:10000};
createRoot(document.getElementById('app')).render(<main className="space-y-4 p-4"><div data-row="1" className="flex flex-wrap items-center gap-2"><PartyRow facts={{...F,balance:4200}} adds={300}/></div><div data-row="2" className="flex flex-wrap items-center gap-2"><PartyRow facts={{...F,balance:9300,rule:'STOP'}} adds={2100}/></div><div data-row="3" className="flex flex-wrap items-center gap-2"><PartyRow facts={{...F,balance:9300,cheques:1000,rule:'WARN'}} adds={0}/></div>
<div data-bars="" className="max-w-sm space-y-3"><CreditBar balance={4200} limit={10000}/><CreditBar balance={9300} limit={10000}/><CreditBar balance={12450} limit={10000}/></div><CreditLimitDialog/></main>);`);
    const { rolldown } = await import('rolldown');
    const bundle = await rolldown({
      input: entry, platform: 'browser', cwd: root, logLevel: 'silent', resolve: { alias: { '@': path.join(root, 'src') } }, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [{
        name: 'stubs',
        resolveId(s) {
          if (own[s]) return '\0own:' + s;
          if (['react', 'react/jsx-runtime', 'react-dom/client'].includes(s)) return require.resolve(s);
        },
        load: (id) => (id.startsWith('\0own:') ? own[id.slice(5)] : undefined),
      }],
    });
    const code = (await bundle.generate({ format: 'iife', codeSplitting: false })).output[0].code;
    await bundle.close();
    browser = await chromium.launch({ headless: true });
    const open = async (width = 1200) => {
      const page = await browser.newPage({ viewport: { width, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.setContent(`<!doctype html><style>${CSS}</style><div id="app"></div>`);
      await page.addScriptTag({ content: code });
      await page.locator('[data-row="1"]').waitFor();
      page.start = (a, data = { customerId: 'c 1', total: 2100 }) => page.evaluate(([x, d]) => { window.__calls = []; window.__opened = []; window.__ask = x; window.save(d); }, [a, data]);
      page.done = async () => { await page.waitForFunction(() => window.__done); return page.evaluate(() => window.__done); };
      page.dlg = page.getByRole('dialog');
      page.shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });
      return page;
    };

    await t.test('Warn: Go back saves nothing, Save anyway sends the same save with the answer', async () => {
      const page = await open();
      await page.start(ask());
      await page.dlg.waitFor();
      assert.match(await page.dlg.innerText(), /Bright Star Cafe goes over the credit limit[\s\S]*Balance now[\s\S]*9,300\.00[\s\S]*2,100\.00[\s\S]*New balance[\s\S]*11,400\.00[\s\S]*Over by[\s\S]*1,400\.00/);
      await page.shot('934-warn.png');
      // Enter does not save by accident: Go back has the focus
      await page.keyboard.press('Enter');
      assert.deepEqual(await page.done(), { error: 'Not saved. Bright Star Cafe is over the credit limit.' });
      assert.equal(await page.dlg.count(), 0);
      await page.start(ask());
      await page.getByRole('button', { name: 'Save anyway' }).click();
      assert.deepEqual(await page.done(), { ok: { id: 'x' } });
      assert.deepEqual(await page.evaluate(() => window.__calls.at(-1)), { customerId: 'c 1', total: 2100, creditLimitOk: { key: 'k1', reason: '' } });
      assert.deepEqual(page.errors, []);
      await page.close();
    });

    await t.test('Stop without the right: no way to save; Receive payment opens a receipt beside the form', async () => {
      const page = await open();
      await page.start(ask({ rule: 'STOP', may: false }));
      await page.dlg.waitFor();
      assert.equal(await page.getByRole('button', { name: /^Save/ }).count(), 0);
      assert.match(await page.dlg.innerText(), /Not saved: over the credit limit[\s\S]*What you typed stays on the screen/);
      await page.shot('934-stop.png');
      await page.getByRole('button', { name: 'Receive payment' }).click();
      assert.match((await page.done()).error, /^Not saved/);
      assert.deepEqual((await page.evaluate(() => window.__opened))[0].filter((_, i) => i !== 1), ['/receipts/new?customerId=c%201', 'New receipt', { separate: true }]);
      // without the right to make receipts there is only Go back; without the right to see balances there are no figures
      await page.start(ask({ rule: 'STOP', may: false, receipts: false, figures: null }));
      await page.dlg.waitFor();
      assert.equal(await page.dlg.getByRole('button').count(), 1);
      assert.doesNotMatch(await page.dlg.innerText(), /9,300|Over by/);
      await page.keyboard.press('Escape');
      assert.match((await page.done()).error, /^Not saved/);
      assert.deepEqual(page.errors, []);
      await page.close();
    });

    await t.test('Stop with the right: a reason is needed, on a phone too', async () => {
      const page = await open(390);
      await page.start(ask({ rule: 'STOP', overdue: { amount: 700, count: 2, oldestDays: 75, allowedDays: 60 } }));
      const saveIt = page.getByRole('button', { name: 'Save above limit' });
      await saveIt.waitFor();
      assert.match((await page.dlg.innerText()).replace(/\s+/g, ' '), /2 invoices are 60 days or more past the due date: .*700\.00\. The oldest is 75 days late/);
      assert.equal(await saveIt.isDisabled(), true);
      await page.keyboard.type('ok');
      assert.equal(await saveIt.isDisabled(), true);
      await page.keyboard.type(', cheque on Sunday');
      await page.shot('934-reason-phone.png');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await page.keyboard.press('Enter');
      assert.deepEqual(await page.done(), { ok: { id: 'x' } });
      assert.deepEqual(await page.evaluate(() => window.__calls.at(-1).creditLimitOk), { key: 'k1', reason: 'ok, cheque on Sunday' });
      // the next question starts empty; only overdue: other words
      await page.start(ask({ key: 'k2', rule: 'STOP', figures: null, overLimit: false, overdue: { amount: 700, count: 1, oldestDays: 60, allowedDays: 60 } }));
      await page.getByRole('heading', { name: 'Save with overdue invoices?' }).waitFor();
      assert.equal(await page.getByLabel('Reason').inputValue(), '');
      await page.getByRole('button', { name: 'Go back' }).click();
      assert.deepEqual(await page.done(), { error: 'Not saved. Bright Star Cafe has invoices that are too long overdue.' });
      assert.deepEqual(page.errors, []);
      await page.close();
    });

    await t.test('the row of the invoice and the bar of the customer', async () => {
      const page = await open();
      const row = async (n) => (await page.locator(`[data-row="${n}"]`).innerText()).replace(/\s+/g, ' ');
      assert.match(await row(1), /After this invoice .*4,500\.00\s*Credit limit .*10,000\.00 · left .*5,500\.00/);
      assert.match(await row(2), /After this invoice .*11,400\.00\s*Credit limit .*10,000\.00 · over by .*1,400\.00/);
      assert.match(await row(3), /Cheques not cleared .*1,000\.00\s*Credit limit .* · over by .*300\.00/);
      assert.deepEqual(await page.locator('[data-bars] [data-credit-bar]').evaluateAll((l) => l.map((e) => e.dataset.creditBar)), ['ok', 'near', 'over']);
      // on a phone the row wraps, it does not run past the screen
      await page.setViewportSize({ width: 390, height: 800 });
      for (const chip of await page.locator('[data-fact="credit"]').all()) { const b = await chip.boundingBox(); assert.ok(b.x + b.width <= 390, JSON.stringify(b)); }
      await page.shot('934-rows.png');
      await page.close();
    });
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
