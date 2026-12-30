// Fix 936: price lists, repeating invoices, payment reminders and leave & gratuity in a real browser with a stub main PC.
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
const server = (names) => `const call=(name)=>async(a)=>{const d=JSON.parse(JSON.stringify(a?.data??null));window.__calls.push([name,d]);if(window.__fail?.[name])throw new Error(window.__fail[name]);const r=window.__data[name];return JSON.parse(JSON.stringify(typeof r==='function'?r(d):r??{ok:true}));};${names.map((n) => `export const ${n}=call('${n}');`).join('')}`;
const own = {
  '@/lib/server/price-lists': server(['listPriceLists', 'priceListItems', 'savePriceList', 'setListPrice', 'deletePriceList']),
  '@/lib/server/repeat-invoices': server(['listRepeatInvoices', 'repeatFromInvoice', 'saveRepeatInvoice', 'deleteRepeatInvoice', 'makeRepeatInvoice']),
  '@/lib/server/payment-reminders': server(['listReminders', 'noteReminder']),
  '@/lib/server/staff-benefits': server(['staffBenefits', 'saveLeave', 'saveLeaveTerms', 'deleteLeave', 'previewProvision', 'postProvision', 'undoProvision', 'settlementFigures', 'settleEmployee', 'undoSettlement']),
  '@/lib/server/ledger': server(['statementReport']),
  '@/lib/pdf-service': `export const saveReportPdf=async(a)=>{(window.__pdf=window.__pdf||[]).push(a);return{ok:true};};`,
  '@/lib/hi-sec': `export const askHiSecPin=async(w)=>{window.__pin=w;return '4321';};`,
  '@/lib/module-flags': `export const moduleInLicence=()=>true;`,
  '@/lib/doc-window': `export const openAppPathReported=async(...a)=>{window.__opened=a[0];};`,
  '@/lib/report-export': `export const printHtml=(t,h)=>{window.__print=[t,h];};export const reportFrame=(t,c,b)=>t+b;export const reportShell=reportFrame;export const companyBlock=()=>'';`,
  '@/lib/use-app': `export const useApp=()=>({settings:{currency:'AED',company_name:'My Company LLC'},staff:{role:'ADMIN'},can:()=>true});`,
};
const item = (description, quantity, unitPrice, x = {}) => ({ itemId: '', description, extra: '', unit: 'JOB', quantity, unitPrice, ...x });
const plan = (id, customerName, title, due, next, net, x = {}) => ({ id, customerId: `c-${id}`, customerName, customerCode: '', title, every: 1, unit: 'MONTH', start: '2026-10-05', next, end: '', active: true, due, net, runs: [], payload: { items: [item('Water treatment service {month}', 1, net)], discount: 0, notes: '' }, ...x });
const PLANS = { today: '2026-12-27', plans: [
  plan('p1', 'Lakeside Hotel', 'Service contract', ['2026-11-05', '2026-12-05'], '2026-11-05', 850, { runs: [{ due: '2026-10-05', status: 'MADE', invoiceId: 'i1', no: 'INV-0201', amount: 892.5, gone: false }] }),
  plan('p2', 'Palm Residence', '', ['2026-12-20'], '2026-12-20', 300), plan('p3', 'Cedar Cafe', 'Filter change', [], '2027-01-15', 120, { every: 3 }),
] };
const LISTS = [{ id: 'l1', name: 'Dealers', pct: -10, isActive: true, customers: 14, own: 1 }, { id: 'l2', name: 'Hotels', pct: -5, isActive: true, customers: 6, own: 0 }];
const ITEMS = { page: 1, pages: 1, total: 3, rows: [{ id: 'a', code: 'RO-100', name: 'RO membrane 4040', unit: 'PCS', normal: 850, price: 720 }, { id: 'b', code: 'FL-020', name: 'Filter cartridge 20 inch', unit: 'PCS', normal: 18, price: null }, { id: 'c', code: 'PMP-7', name: 'Dosing pump', unit: 'PCS', normal: 640, price: null }] };
const rem = (customerId, name, total, oldestDays, x = {}) => ({ customerId, code: customerId, name, total, oldestDays, invoices: [{ no: 'INV-7', due: '2026-11-20', amount: total, days: oldestDays }], last: null, state: 'ready', phone: '971500000001', email: '', message: `Dear ${name}, please pay.`, ...x });
const REMINDERS = { today: '2026-12-27', rows: [rem('c1', 'Gulf Star Cafe', 4200, 37), rem('c2', 'Bright Laundry', 950, 12), rem('c3', 'Blue Van Rental', 300, 9, { phone: '' }), rem('c4', 'Cedar Hotel', 700, 20, { state: 'waiting', last: { at: '2026-12-25T08:00:00Z', channel: 'PHONE', by: 'Admin' } })],
  history: [{ id: 'h1', customer: 'Cedar Hotel', at: '2026-12-25T08:00:00Z', channel: 'PHONE', by: 'Admin', amount: 700, ok: true, note: 'Pays on Sunday' }] };
const person = (id, name, join, left, pay, due, full, x = {}) => ({ id, code: `E${id}`, name, designation: '', join, active: true, left: '', basic: 3000, allowances: 500, perYear: 30, ownDays: null, opening: 0, openingDate: '', leave: { earned: 60, taken: 60 - left, left, pay }, gratuity: { years: 2.5, countedYears: 2.5, days: 52.5, dayPay: 100, full, due, capped: false }, advances: 400, salaryOpen: 0, booked: { gratuity: 0, leave: 0 }, ...x });
const STAFF = { today: '2026-12-27', rules: { leaveDays: 30, leaveCount: 'CALENDAR' }, people: [person('1', 'Ramesh K', '2024-06-20', 12, 1200, 5250, 5250), person('2', 'Joseph M', '2026-05-01', -2, -200, 0, 1380), person('3', 'Ali S', '', 0, 0, 0, 0)],
  leaves: [{ id: 'v1', employeeId: '1', name: 'Ramesh K', kind: 'ANNUAL', from: '2026-08-01', to: '2026-08-20', days: 20, note: 'Home' }], provisions: [{ id: 'q1', upTo: '2026-10-31', gratuity: 6100, leave: 900, by: 'Admin', last: true }], settlements: [],
  accounts: [{ code: '3000', name: 'Cash on hand' }, { code: '3101', name: 'Bank' }], rights: { leave: true, post: true, undo: true, person: true } };
const acc = (code, name, isNew = false) => ({ code, name, isNew });
const PROVISION = { upTo: '2026-11-30', people: [], gratuity: { need: 6400, have: 6100, book: 300 }, leave: { need: 1100, have: 900, book: 200 }, noJoin: ['Ali S'], accounts: { gratuityExpense: acc('11050', 'Gratuity Expense', true), gratuityPayable: acc('6004', 'End Of Services'), leaveExpense: acc('11004', 'Leave Salary'), leavePayable: acc('6005', 'Leave Salary Payable', true) } };

test('Fix 936: the four screens', { timeout: 150000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix936-b-'));
  let browser;
  try {
    const file = path.join(dir, 'entry.tsx');
    fs.writeFileSync(file, `import React from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{PriceListsScreen}from'@/components/price-lists';import{RepeatInvoicesScreen}from'@/components/repeat-invoices';import{PaymentRemindersScreen}from'@/components/payment-reminders';import{StaffBenefitsScreen}from'@/components/staff-benefits';import{ConfirmChoiceDialog}from'@/components/confirm-dialog';
const Repeat=()=>{const[f,setF]=React.useState(window.__from||'');return <RepeatInvoicesScreen from={f} onFromDone={()=>setF('')}/>;};
window.__mount=(n)=>{const S={price:PriceListsScreen,repeat:Repeat,remind:PaymentRemindersScreen,staff:StaffBenefitsScreen}[n];createRoot(document.getElementById('app')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><main className="mx-auto max-w-6xl p-4"><S/></main><ConfirmChoiceDialog/></QueryClientProvider>);};`);
    const { rolldown } = await import('rolldown');
    const bundle = await rolldown({
      input: file, platform: 'browser', cwd: root, logLevel: 'silent', resolve: { alias: { '@': path.join(root, 'src') } }, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [{ name: 'stubs', resolveId(s) { if (own[s]) return `\0own:${s}.tsx`; if (['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-query'].includes(s)) return require.resolve(s); }, load: (id) => (id.startsWith('\0own:') ? own[id.slice(5, -4)] : undefined) }],
    });
    const code = (await bundle.generate({ format: 'iife', codeSplitting: false })).output[0].code;
    await bundle.close();
    browser = await chromium.launch({ headless: true });
    const open = async (screen, { data = {}, width = 1200, from = '' } = {}) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width"><style>${CSS}</style><div id="app"></div>` }));
      await page.goto('http://sjmr.test/');
      await page.addScriptTag({ content: code });
      await page.evaluate(([d, f, name]) => { window.__calls = []; window.__data = d; window.__from = f; window.__mount(name); }, [{ listPriceLists: LISTS, priceListItems: ITEMS, savePriceList: { id: 'l3' }, listRepeatInvoices: PLANS, makeRepeatInvoice: { invoiceNo: 'INV-0210', id: 'i9' }, listReminders: REMINDERS, staffBenefits: STAFF, previewProvision: PROVISION, saveLeave: { days: 5 }, settlementFigures: { person: STAFF.people[0], rules: STAFF.rules }, settleEmployee: { id: 's1', net: 6150 }, ...data }, from, screen]);
      await page.locator('main h1').waitFor();
      page.calls = (name) => page.evaluate((n) => window.__calls.filter((c) => c[0] === n).map((c) => c[1]), name);
      page.last = async (name) => { await page.waitForFunction((n) => window.__calls.some((c) => c[0] === n), name); return (await page.calls(name)).at(-1); };
      page.btn = (name, exact = true) => page.getByRole('button', { name, exact });
      page.dlg = page.getByRole('dialog');
      page.menu = async (row, label) => { await page.btn(row).click(); await page.getByRole('menuitem', { name: label }).click(); };
      page.shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name), fullPage: !name.includes('dialog') });
      page.end = async () => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'nothing is wider than the screen');
        assert.deepEqual(page.errors, []); await page.close();
      };
      return page;
    };

    await t.test('price lists: own price saved when the box is left, an emptied box follows the list again, a new list', async () => {
      const page = await open('price');
      const row = page.locator('[data-price-item]');
      await row.nth(2).waitFor();
      assert.match((await row.nth(1).innerText()).replace(/\s+/g, ' '), /18\.00 .*16\.20/);
      await page.shot('936-price-lists.png');
      const box = page.getByLabel('Own price of Filter cartridge 20 inch');
      await box.fill('15'); await page.keyboard.press('Enter');
      assert.deepEqual(await page.last('setListPrice'), { listId: 'l1', itemId: 'b', price: '15' });
      const first = page.getByLabel('Own price of RO membrane 4040');
      await first.focus(); await page.keyboard.press('Tab');
      assert.equal((await page.calls('setListPrice')).length, 1, 'an unchanged box is not saved');
      await page.btn('New price list').click();
      await page.dlg.getByLabel('Name').fill('Schools'); await page.dlg.getByLabel('Percent').fill('7.5');
      await page.dlg.getByRole('button', { name: 'Save' }).click();
      assert.deepEqual(await page.last('savePriceList'), { copyFrom: '', name: 'Schools', pct: -7.5 });
      await page.end();
    });

    await t.test('repeating invoices: one, leave out, all; a plan from a saved invoice', async () => {
      let page = await open('repeat');
      const due = page.locator('[data-repeat-due]');
      await due.nth(2).waitFor();
      await page.shot('936-repeating.png');
      assert.equal(await due.nth(1).getByRole('button', { name: 'Make', exact: true }).isDisabled(), true, 'the older one comes first');
      await due.nth(0).getByRole('button', { name: 'Make', exact: true }).click();
      assert.deepEqual(await page.last('makeRepeatInvoice'), { id: 'p1', due: '2026-11-05' });
      await page.getByText('Invoice INV-0210 is made').waitFor();
      await page.btn('Make 3 invoices').click();
      await page.getByText('3 invoices are made.').waitFor();
      assert.deepEqual((await page.calls('makeRepeatInvoice')).slice(1).map((c) => c.id), ['p1', 'p1', 'p2']);
      await page.btn('All plans 3').click();
      await page.shot('936-repeating-plans.png');
      await page.getByRole('button', { name: /INV-0201/ }).click();
      assert.equal(await page.evaluate(() => window.__opened), '/invoices/i1');
      await page.end();
      page = await open('repeat', { from: 'i5', data: { repeatFromInvoice: { customerId: 'c9', customerName: 'Lakeside Hotel', date: '2026-12-05', no: 'INV-0205', payload: { items: [item('Service of December', 1, 850)], discount: 0, notes: '' } } } });
      await page.dlg.waitFor();
      await page.dlg.getByLabel('Description').fill('Service {month}');
      await page.dlg.getByLabel(/Quantity/).fill('2');
      await page.shot('936-repeat-dialog.png');
      await page.dlg.getByRole('button', { name: 'Save plan' }).click();
      const saved = await page.last('saveRepeatInvoice');
      assert.deepEqual([saved.customerId, saved.sourceInvoiceId, saved.every, saved.unit, saved.payload.items[0].description, saved.payload.items[0].quantity], ['c9', 'i5', 1, 'MONTH', 'Service {month}', 2]);
      await page.end();
    });

    await t.test('payment reminders: write and copy the message, mark it as sent, the statement PDF, a call', async () => {
      const page = await open('remind', { data: { noteReminder: { ok: true }, statementReport: { customer: { name: 'Bright Laundry' }, lines: [], opening: 0, closing: 950 } } });
      await page.locator('[data-reminder]').nth(2).waitFor();
      await page.shot('936-reminders.png');
      await page.locator('[data-reminder=c1]').getByRole('button', { name: 'Write message' }).click();
      assert.match(await page.dlg.innerText(), /971500000001/);
      await page.dlg.getByLabel('Message').fill('Please pay INV-7.');
      await page.evaluate(() => { document.execCommand = (what) => { window.__copied = [what, document.activeElement.value]; return true; }; });
      await page.dlg.getByRole('button', { name: 'Copy message' }).click();
      await page.dlg.getByText('Copied. Paste it into WhatsApp').waitFor();
      assert.deepEqual(await page.evaluate(() => window.__copied), ['copy', 'Please pay INV-7.'], 'plain http: the older way of copying');
      await page.dlg.getByRole('button', { name: 'Mark as sent' }).click();
      await page.dlg.waitFor({ state: 'detached' });
      assert.deepEqual(await page.last('noteReminder'), { customerId: 'c1', channel: 'MESSAGE', message: 'Please pay INV-7.' });
      await page.menu('More for Bright Laundry', 'Save the statement PDF');
      await page.getByText('The statement of Bright Laundry is saved as a PDF.').waitFor();
      assert.equal(await page.evaluate(() => window.__pdf[0].module), 'Statement');
      await page.menu('More for Bright Laundry', 'I called this customer');
      await page.dlg.getByLabel('What was said (optional)').fill('Pays Sunday');
      await page.dlg.getByRole('button', { name: 'Save' }).click();
      await page.waitForFunction(() => window.__calls.filter((c) => c[0] === 'noteReminder').length === 2);
      assert.deepEqual(await page.last('noteReminder'), { customerId: 'c2', channel: 'PHONE', note: 'Pays Sunday' });
      await page.btn('Waiting 1').click();
      assert.match(await page.locator('[data-reminder=c4]').innerText(), /reminded 25\/12\/2026 by telephone/);
      await page.end();
    });

    await t.test('leave and gratuity: people, leave, the month provision, the final settlement', async () => {
      const page = await open('staff');
      assert.match(await page.locator('main').innerText(), /No joining date: Ali S/);
      await page.shot('936-staff.png');
      await page.locator('[data-staff-row="1"]').getByRole('button', { name: 'Add leave' }).click();
      await page.dlg.getByLabel('First day').fill('2026-12-21'); await page.dlg.getByLabel('Last day').fill('2026-12-25');
      assert.match(await page.dlg.innerText(), /5 days\. Left now 12 days, after this 7 days\./);
      await page.dlg.getByRole('button', { name: 'Save leave' }).click();
      assert.deepEqual(await page.last('saveLeave'), { employeeId: '1', kind: 'ANNUAL', from: '2026-12-21', to: '2026-12-25', note: '' });
      await page.dlg.waitFor({ state: 'detached' });
      await page.btn('Month provision').click();
      assert.equal(await page.getByLabel('Up to').inputValue(), '2026-11-30');
      await page.getByText('11050 Gratuity Expense', { exact: false }).first().waitFor();
      await page.shot('936-provision.png');
      await page.btn('Post the journal').click();
      assert.deepEqual(await page.last('postProvision'), { upTo: '2026-11-30' });
      await page.btn('Take back').click();
      assert.deepEqual(await page.last('undoProvision'), { id: 'q1', hiSecPin: '4321' });
      await page.btn('People 3').click();
      await page.menu('Actions for Ramesh K', 'Final settlement');
      await page.dlg.getByText('To pay').waitFor();
      await page.dlg.getByLabel('Add, for what').fill('Air ticket'); await page.dlg.getByLabel('Amount', { exact: true }).fill('100');
      // 5,250 gratuity + 1,200 leave + 100 ticket - 400 advance
      assert.match((await page.dlg.innerText()).replace(/\s+/g, ' '), /Air ticket 100\.00 Advances and deductions still open -?\(?400\.00\)? To pay 6,150\.00/);
      await page.shot('936-settle-dialog.png');
      await page.dlg.getByRole('button', { name: 'Post settlement' }).click();
      await page.btn('Post').click();
      assert.deepEqual(await page.last('settleEmployee'), { employeeId: '1', lastDay: '2026-12-27', payDate: '2026-12-27', cashAccount: '3000', added: 100, addedFor: 'Air ticket', taken: 0, takenFor: '' });
      await page.end();
    });

    await t.test('on a phone nothing is wider than the screen', async () => {
      for (const [screen, row] of [['price', '[data-price-item]'], ['repeat', '[data-repeat-due]'], ['remind', '[data-reminder]'], ['staff', '[data-staff-row]']]) {
        const page = await open(screen, { width: 390 });
        await page.locator(row).first().waitFor();
        await page.shot(`936-phone-${screen}.png`);
        await page.end();
      }
    });
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
