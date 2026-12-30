// Fix 935: the bank reconciliation screen in a real browser with a stub main PC: tick, Maybe, Add, Choose, import a CSV file, finish, open again.
// SJMR_SHOTS=<folder> keeps pictures, SJMR_CSS=<file> styles them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.SJMR_SHOTS, CSS = process.env.SJMR_CSS ? fs.readFileSync(process.env.SJMR_CSS, 'utf8') : '';
const actions = ['bankReconReport', 'finishBankRecon', 'refuseBankMatch', 'reopenBankRecon', 'startBankRecon', 'tickBank', 'tickEqualLines', 'untickBank', 'addFromBank', 'bankAddOptions', 'importBankLines', 'removeBankLines'];
const own = {
  '@/lib/server/bank-recon': `const call=(name)=>async(a)=>{window.__calls.push([name,JSON.parse(JSON.stringify(a?.data??null))]);return window.__answer(name,a?.data);};export const getBankRecon=async(a)=>{window.__asked=a.data;return JSON.parse(JSON.stringify(window.__view));};${actions.map((n) => `export const ${n}=call('${n}');`).join('')}`,
  '@/lib/server/pdc': `export const pdcDraftJournal=async(a)=>{window.__calls.push(['pdcDraftJournal',a.data]);return{date:'2026-12-01',lines:[]};};`,
  '@/lib/server/masters': `export const listSuppliers=async()=>[{id:'s1',name:'National Bank',supplier_code:'V009',balance:0,is_active:true}];export const listCustomers=async()=>[{id:'c1',name:'Gulf Star Cafe',customer_code:'C010',balance:900,is_active:true}];`,
  '@/lib/server/sales': `export const customerInvoices=async()=>[{id:'i1',invoiceNo:'INV-88',date:'2026-11-02',balance:900}];`,
  '@/lib/server/purchases': `export const supplierPurchases=async()=>[];`,
  '@/lib/hi-sec': `export const askHiSecPin=async(w)=>{window.__pin=w;return '4321';};`,
  '@/lib/jv-prefill': `export const stashJvPrefill=(d)=>{window.__draft=d;};`,
  '@/lib/doc-window': `export const openAppPath=async(...a)=>{window.__opened=a;return '';};`,
  '@/lib/report-export': `export const downloadExcel=async(f,s)=>{window.__excel=[f,s];};export const printHtml=(t,h)=>{window.__print=[t,h];};`,
  '@/lib/pdf-service': `export const saveReportPdf=async(a)=>{window.__pdf=a;return{ok:true};};`,
  '@/lib/resource-guard': `export const heavyJobBlocked=async()=>'';export const printSizeVerdict=()=>'';`,
  '@/lib/use-app': `export const useApp=()=>({settings:{currency:'AED',company_name:'My Company LLC'},staff:{role:'ADMIN'},can:()=>true});`,
};
const line = (id, date, text, amount, state, x = {}) => ({ id, date, text, chequeNo: '', amount, balance: null, groupId: state === 'ticked' ? `g-${id}` : '', refused: [], state, entryId: '', hint: '', pdc: null, ...x });
const entry = (id, date, no, party, amount, x = {}) => ({ id, voucherId: `v-${id}`, date, no, party, details: '', type: 'Receipt', chequeNo: '', amount, groupId: '', old: false, ticked: false, byHand: false, ...x });
const VIEW = {
  accounts: [{ code: '3101', name: 'National Bank current account', doneTo: '2026-10-31' }, { code: '3102', name: 'Savings', doneTo: '' }],
  account: { code: '3101', name: 'National Bank current account', doneTo: '2026-10-31' },
  recon: { id: 'r1', end: '2026-11-30', closing: 48210.75, startDate: '2026-10-31', startBalance: 42500 },
  start: { date: '2026-10-31', balance: 42500, first: false },
  lines: [
    line('l1', '2026-11-03', 'TRF AL NOOR TRADING', 5250, 'ticked'), line('l2', '2026-11-05', 'CHQ CLEARING', -3150, 'ticked', { chequeNo: '000451' }),
    line('l3', '2026-11-08', 'POS SETTLEMENT', 2415.5, 'ticked'), line('l4', '2026-11-14', 'CASH DEPOSIT', 1200, 'maybe', { entryId: 'e5' }),
    line('l5', '2026-11-20', 'TRF GULF STAR', 900, 'none', { hint: 'Invoice INV-88 is open' }), line('l6', '2026-11-25', 'CHQ 000460', -750, 'none', { pdc: { kind: 'payable', id: 'p7', chequeNo: '000460', party: 'Desert Stationery' } }),
    line('l7', '2026-11-28', 'MONTHLY CHARGE NOV', -52.5, 'none'),
  ],
  entries: [
    entry('e1', '2026-11-02', 'RV-0112', 'Al Noor Trading', 5250, { groupId: 'g-l1', ticked: true }), entry('e2', '2026-11-01', 'PV-0087', 'Desert Stationery', -3150, { groupId: 'g-l2', ticked: true, chequeNo: '000451' }),
    entry('e3', '2026-11-07', 'POS-0301', 'Walk-in', 1400, { groupId: 'g-l3', ticked: true }), entry('e4', '2026-11-07', 'POS-0302', 'Walk-in', 1015.5, { groupId: 'g-l3', ticked: true }),
    entry('e5', '2026-11-02', 'JV-0031', '', 1200, { details: 'Cash to bank' }), entry('e6', '2026-11-27', 'PV-0093', 'Blue Van Rental', -2000, { chequeNo: '000462' }), entry('e7', '2026-11-30', 'RV-0121', 'Bright Star Cafe', 640),
  ],
  figures: { book: 46855.5, notPresented: 2000, notCredited: 640, older: 0, should: 48215.5, closing: 48210.75, difference: -4.75 },
  left: 1195.25, ticked: 4515.5, changed: [], olderOpen: 0, columns: null, rights: { expense: true, receipt: true, payment: true, bill: true, pdc: true }, auto: true,
  done: [{ id: 'r0', end: '2026-10-31', closing: 42500, by: 'Admin', at: '2026-11-03T08:00:00.000Z', last: true }, { id: 'r-1', end: '2026-09-30', closing: 39000, by: 'Admin', at: '2026-10-03T08:00:00.000Z', last: false }],
};
const OPTIONS = { expenses: [{ code: '12050', name: 'Bank charges' }], incomes: [{ code: '10010', name: 'Other income' }], money: [{ code: '3000', name: 'Cash on hand' }], services: [{ id: 'sv1', name: 'Bank service', account: 'Bank charges' }], rates: [{ id: 't5', name: 'VAT 5%', rate: 5 }], suggestion: null };

test('Fix 935: the bank reconciliation screen', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix935-b-'));
  let browser;
  try {
    const file = path.join(dir, 'entry.tsx');
    fs.writeFileSync(file, `import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{BankReconScreen}from'@/components/bank-recon';import{ConfirmChoiceDialog}from'@/components/confirm-dialog';
window.__mount=()=>createRoot(document.getElementById('app')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><main className="mx-auto max-w-6xl p-4"><BankReconScreen wanted="3101"/></main><ConfirmChoiceDialog/></QueryClientProvider>);`);
    const { rolldown } = await import('rolldown');
    const bundle = await rolldown({
      input: file, platform: 'browser', cwd: root, logLevel: 'silent', resolve: { alias: { '@': path.join(root, 'src') } }, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [{
        name: 'stubs',
        resolveId(s) {
          if (own[s]) return '\0own:' + s;
          if (['react', 'react/jsx-runtime', 'react-dom/client', '@tanstack/react-query'].includes(s)) return require.resolve(s);
        },
        load: (id) => (id.startsWith('\0own:') ? own[id.slice(5)] : undefined),
      }],
    });
    const code = (await bundle.generate({ format: 'iife', codeSplitting: false })).output[0].code;
    await bundle.close();
    browser = await chromium.launch({ headless: true });
    const open = async (change = {}, width = 1200) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><style>${CSS}</style><div id="app"></div>` }));
      await page.goto('http://sjmr.test/');
      await page.addScriptTag({ content: code });
      await page.evaluate(([view, options]) => {
        window.__calls = []; window.__view = view;
        window.__answer = (name) => ({ bankAddOptions: options, tickEqualLines: { ticked: 2 }, addFromBank: { no: 'JV-0040' }, importBankLines: { added: 3, here: 1, finished: 0, ticked: 2 }, bankReconReport: { account: 'National Bank', accountCode: '3101', end: '2026-10-31', startDate: '2026-09-30', startBalance: 39000, ticked: 3500, figures: { book: 42000, notPresented: 500, notCredited: 0, older: 0, should: 42500, closing: 42500, difference: 0 }, open: [{ date: '2026-10-30', no: 'PV-0080', party: 'Blue Van Rental', details: '', chequeNo: '000440', amount: -500 }], by: 'Admin', at: '2026-11-03T08:00:00.000Z' } }[name] ?? {});
        window.__mount();
      }, [{ ...VIEW, ...change }, OPTIONS]);
      await page.locator('[data-bank-recon] h1').waitFor();
      await page.getByRole('button', { name: 'Import statement' }).waitFor();
      page.last = async (name) => { await page.waitForFunction((n) => window.__calls.at(-1)?.[0] === n, name); return page.evaluate(() => window.__calls.at(-1)[1]); };
      page.line = (n) => page.locator('[data-bank-line]').nth(n);
      page.dlg = page.getByRole('dialog');
      page.pick = (name) => page.locator('button, [role=option]').filter({ hasText: name, visible: true }).last().click();
      page.shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
      page.end = async () => { assert.deepEqual(page.errors, []); await page.close(); };
      return page;
    };
    const words = async (l) => (await l.innerText()).replace(/\s+/g, ' ');

    await t.test('the table, the figures, the chips and the buttons of a line', async () => {
      const page = await open();
      await page.line(6).waitFor();
      assert.match(await words(page.line(1)), /05\/11\/2026 CHQ CLEARING · 000451 .*-?3,150\.00.*Same PV-0087 · Desert Stationery · chq 000451/);
      assert.match(await words(page.line(2)), /2 entries POS-0301 \+ POS-0302 .*2,415\.50/);
      assert.match(await words(page.line(3)), /Maybe JV-0031 · Cash to bank · 02\/11\/2026/);
      assert.match(await words(page.line(4)), /Not in SJMR Invoice INV-88 is open/);
      assert.match(await words(page.locator('[data-figure="Left to explain"]')), /1,195\.25/);
      assert.match(await words(page.locator('[data-figure="With ticked lines"]')), /47,015\.50/);
      // the entry a Maybe line points at is named there; the open ones are listed below
      assert.match(await words(page.locator('[data-bank-books]')), /JV-0031 .*See Maybe above.*PV-0093 · Blue Van Rental · chq 000462 ?Cheque not presented yet.*RV-0121 · Bright Star Cafe ?Not credited yet/);
      assert.equal(await page.getByRole('button', { name: 'Finish', exact: true }).isDisabled(), true);
      await page.shot('935-screen.png');
      await page.getByRole('button', { name: 'Not in SJMR 3' }).click();
      assert.equal(await page.locator('[data-bank-line]').count(), 3);
      await page.getByRole('button', { name: 'All 7' }).click();
      await page.getByRole('button', { name: 'Yes, same' }).click();
      assert.deepEqual(await page.last('tickBank'), { account: '3101', lineIds: ['l4'], entryIds: ['e5'] });
      await page.getByRole('button', { name: 'No', exact: true }).click();
      assert.deepEqual(await page.last('refuseBankMatch'), { account: '3101', lineId: 'l4', entryId: 'e5' });
      await page.getByRole('checkbox', { name: 'Tick TRF AL NOOR TRADING' }).click();
      assert.deepEqual(await page.last('untickBank'), { account: '3101', groupId: 'g-l1' });
      await page.getByRole('checkbox', { name: 'Tick RV-0121' }).click();
      assert.deepEqual(await page.last('tickBank'), { account: '3101', entryIds: ['e7'] });
      // a cheque that waits in PDC: its journal is prepared with the date of the bank
      await page.getByRole('button', { name: 'Clear this cheque' }).click();
      assert.deepEqual(await page.last('pdcDraftJournal'), { kind: 'payable', id: 'p7', action: 'CLEARED', clearAccount: '3101' });
      await page.waitForFunction(() => window.__opened);
      assert.deepEqual(await page.evaluate(() => [window.__draft.date, window.__opened[0]]), ['2026-11-25', '/journals']);
      // the closing balance is saved when the box is left, and only when it changed
      const n = await page.evaluate(() => window.__calls.length), closing = page.getByLabel('Closing balance on it');
      await closing.focus(); await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => window.__calls.length), n);
      await closing.fill('47,015.50'); await page.keyboard.press('Enter');
      assert.deepEqual(await page.last('startBankRecon'), { account: '3101', end: '2026-11-30', closing: 47015.5 });
      await page.end();
    });

    await t.test('Add: an expense, one with tax as a paid bill, and a receipt for its open invoice', async () => {
      const page = await open();
      await page.line(6).getByRole('button', { name: 'Add' }).click();
      const save = page.getByRole('button', { name: 'Save and tick' });
      await page.getByPlaceholder('Search the account').fill('bank ch');
      await page.pick(/Bank charges/);
      await page.dlg.getByRole('checkbox', { name: /Next time/ }).check();
      await page.shot('935-add.png');
      await save.click();
      let sent = await page.last('addFromBank');
      assert.deepEqual([sent.kind, sent.code, sent.lineId, sent.remember, sent.tax], ['expense', '12050', 'l7', true, undefined]);
      await page.getByText('Saved JV-0040 and ticked.').waitFor();
      await page.line(6).getByRole('button', { name: 'Add' }).click();
      await page.dlg.getByRole('checkbox', { name: /With VAT/ }).check();
      await page.getByPlaceholder('Search the name').fill('nat');
      await page.pick(/National Bank/);
      await page.getByLabel('Tax invoice number').fill('NB-1122');
      assert.equal(await save.isDisabled(), true);
      await page.getByLabel('Service item').selectOption('sv1');
      await page.shot('935-add-tax.png');
      await save.click();
      sent = await page.last('addFromBank');
      assert.deepEqual(sent.tax, { supplierId: 's1', billNo: 'NB-1122', itemId: 'sv1', rateId: 't5', net: 50 });
      await page.dlg.waitFor({ state: 'detached' });
      await page.line(4).getByRole('button', { name: 'Add' }).click();
      await page.getByPlaceholder('Search the name').fill('gulf');
      await page.pick(/Gulf Star/);
      await page.waitForFunction(() => [...document.querySelectorAll('[role=dialog] select')].some((s) => s.value === 'i1'));
      await save.click();
      sent = await page.last('addFromBank');
      assert.deepEqual([sent.kind, sent.customerId, sent.invoiceId], ['receipt', 'c1', 'i1']);
      await page.end();
    });

    await t.test('Choose: several entries only when both sides are equal', async () => {
      const page = await open({ entries: [...VIEW.entries.filter((e) => !['e5', 'e6'].includes(e.id)), entry('e8', '2026-11-19', 'RV-0118', 'Gulf Star Cafe', 260)] });
      await page.line(4).getByRole('button', { name: 'Choose' }).click();
      const tick = page.getByRole('button', { name: 'Tick', exact: true });
      await page.dlg.getByRole('checkbox', { name: /RV-0121/ }).check();
      assert.match(await words(page.locator('[data-choose-sum]')), /640\.00 of .*900\.00/);
      assert.equal(await tick.isDisabled(), true);
      await page.dlg.getByRole('checkbox', { name: /RV-0118/ }).check();
      await page.shot('935-choose.png');
      await tick.click();
      const sent = await page.last('tickBank');
      assert.deepEqual([sent.lineIds, sent.entryIds.sort()], [['l5'], ['e7', 'e8']]);
      await page.end();
    });

    await t.test('Import: a CSV file, its columns, the date and the balance are found', async () => {
      const page = await open({ recon: null, lines: [], figures: null, left: 0, ticked: 0, done: [], start: { date: '2026-10-31', balance: 100, first: true } });
      await page.locator('[data-bank-first]').waitFor();
      await page.getByRole('button', { name: 'Import statement' }).click();
      await page.getByLabel('Statement file').setInputFiles({ name: 'november.csv', mimeType: 'text/csv', buffer: Buffer.from('National Bank\nDate,Description,Cheque No,Debit,Credit,Balance\n03/11/2026,TRF AL NOOR,,,"5,250.00","47,750.00"\n05/11/2026,CLEARING,000451,"3,150.00",,"44,600.00"\n28/11/2026,CHARGE,,52.50,,"44,547.50"\n') });
      await page.getByRole('button', { name: 'Import 3 lines' }).waitFor();
      assert.equal(await page.dlg.getByLabel('Statement up to').inputValue(), '2026-11-28');
      assert.equal(await page.dlg.getByLabel('Closing balance on it').inputValue(), '44,547.50');
      await page.shot('935-import.png');
      await page.getByRole('button', { name: 'Import 3 lines' }).click();
      const sent = await page.last('importBankLines');
      assert.deepEqual([sent.lines.length, sent.lines[1].amount, sent.columns.names.out, sent.fileName], [3, -3150, 'Debit', 'november.csv']);
      // the balance before the first line is the start of the first month
      assert.deepEqual(await page.evaluate(() => window.__calls.find((c) => c[0] === 'startBankRecon')[1]), { account: '3101', end: '2026-11-28', closing: 44547.5, startDate: '2026-11-02', startBalance: 42500 });
      await page.getByText('3 lines imported, 2 ticked, 1 were already here.').waitFor();
      await page.getByRole('button', { name: 'Import statement' }).click();
      await page.getByLabel('Statement file').setInputFiles({ name: 'november.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 x') });
      await page.dlg.getByText(/PDF/).waitFor();
      await page.end();
    });

    await t.test('Finish, print a finished month, open it again with a reason and the PIN', async () => {
      const ready = { lines: VIEW.lines.slice(0, 3), left: 0, recon: { ...VIEW.recon, closing: 47015.5 }, figures: { book: 45655.5, notPresented: 2000, notCredited: 640, older: 0, should: 47015.5, closing: 47015.5, difference: 0 } };
      const page = await open(ready);
      await page.getByRole('button', { name: 'Finish', exact: true }).click();
      assert.match(await words(page.dlg), /Finish 30\/11\/2026.*Balance in SJMR .*45,655\.50.*not presented .*2,000\.00.*Deposits not credited .*640\.00.*Should be on the statement .*47,015\.50.*Difference .*0\.00.*open entries come again next month/);
      await page.shot('935-finish.png');
      await page.dlg.getByRole('button', { name: 'Finish' }).click();
      assert.deepEqual(await page.last('finishBankRecon'), { account: '3101' });
      await page.getByText('Finished up to 30/11/2026.').waitFor();
      const months = page.locator('[data-bank-done]');
      await months.locator('summary').click();
      assert.equal(await months.getByRole('button', { name: 'Open again' }).count(), 1);
      await months.getByRole('button', { name: 'Print' }).first().click();
      await page.waitForFunction(() => window.__print);
      const html = (await page.evaluate(() => window.__print[1])).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.match(html, /Bank Reconciliation Statement.*Finished by Admin on 03\/11\/2026.*Balance in SJMR on 31\/10\/2026.*42,000\.00.*not on the statement yet.*PV-0080 .*Blue Van Rental.*000440.*500\.00.*Balance that should be on the statement.*42,500\.00/);
      await months.getByRole('button', { name: 'Excel' }).first().click();
      await page.waitForFunction(() => window.__excel);
      await months.getByRole('button', { name: 'Open again' }).click();
      const go = page.dlg.getByRole('button', { name: 'Open again' });
      assert.equal(await go.isDisabled(), true);
      await page.getByLabel('Reason').fill('cheque was wrong');
      await go.click();
      assert.deepEqual(await page.last('reopenBankRecon'), { id: 'r0', hiSecPin: '4321', reason: 'cheque was wrong' });
      await page.end();
    });

    await t.test('on a phone: cards with wide buttons, nothing past the edge', async () => {
      const page = await open({ lines: VIEW.lines.map((l) => (l.id === 'l1' ? { ...l, state: 'same', groupId: '', entryId: 'e1' } : l)) }, 390);
      await page.line(6).waitFor();
      assert.equal(await page.locator('table').count(), 0);
      if (CSS) assert.ok((await page.line(3).getByRole('button', { name: 'Yes, same' }).boundingBox()).height >= 36);
      await page.getByRole('button', { name: 'Tick 1 equal line' }).click();
      assert.deepEqual(await page.last('tickEqualLines'), { account: '3101' });
      if (CSS) assert.ok((await page.locator('[data-figure]').first().boundingBox()).y === (await page.locator('[data-figure]').last().boundingBox()).y);
      if (CSS) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await page.shot('935-phone.png');
      await page.end();
    });
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
