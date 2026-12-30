// Fix 695: the printed receipt / payment voucher follows the Voucher Design: the description template is applied when the voucher
// has none saved (no invoice link needed), saved text still wins, the design preview shows the account row and says when changes are unsaved.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const appDb = { asStr: x => String(x ?? ''), asNum: x => Number(x || 0), asDate: x => x instanceof Date ? x.toISOString().slice(0,10) : String(x || '').slice(0,10) };
const utils = { formatDate: x => String(x || '').slice(0,10).split('-').reverse().join('/') };
function load(file, mocks = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'), { fileName:file, compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX} }).outputText;
  const mod={exports:{}};
  vm.runInNewContext(code,{module:mod,exports:mod.exports,console,Error,Promise,require(name){
    if(name in mocks)return mocks[name];
    if(name==='@/lib/app-db')return appDb;
    if(name==='@/lib/utils')return utils;
    if(name.startsWith('@/') || name.startsWith('.')) {
      let next=name.startsWith('@/')?'src/'+name.slice(2):path.join(path.dirname(file),name);
      if(!path.extname(next))next+=fs.existsSync(path.join(root,next+'.ts'))?'.ts':'.tsx';
      return load(next,mocks);
    }
    return require(name);
  }});
  return mod.exports;
}
const money = load('src/lib/money.ts');
const common = { '@/lib/money': money };
const vp = load('src/lib/server/voucher-print.ts', common);
const { toSheet } = load('src/lib/print-doc.ts');
const { VoucherPrintSheet } = load('src/components/voucher-print.tsx', common);
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// the "New CW" receipt design from Invoice Design: template with the invoice and customer balance clauses, Arabic on, footer off
const design = {
  enabled: true, showFooter: false, useDefaultDescription: true,
  defaultDescription: 'Payment received{invoice_reference}.\n{invoice_balance_details}\n{customer_balance_details}',
  descriptionArabic: true,
  defaultDescriptionAr: '.{invoice_reference}\n{invoice_balance_details}\n{customer_balance_details}',
};

async function withDb(run) {
  const db = new PGlite();
  try {
    await db.exec(`create table invoices(id text,invoice_no text,invoice_date date,total_amount numeric,customer_id text,balance numeric,status text);
      create table receipts(id text, print_balances jsonb);
      create table receipt_allocations(id text,receipt_id text,invoice_id text,amount numeric);
      create table purchases(id text,supplier_inv_no text,purchase_date date,total_amount numeric,supplier_id text,balance numeric,status text);
      create table vendor_payment_allocations(id text,payment_id text,purchase_id text,amount numeric);
      insert into invoices values('i1','2026/120','2026-12-01',19000,'c1',6000);`);
    await run({ async query(q, p) { return (await db.query(q, p)).rows; } }, db);
  } finally { await db.close(); }
}
const input = (extra = {}) => ({ saved: '', no: 'RV-0106', party: 'MAJID AL SHAMSI', date: '2026-12-10', method: 'CASH', currency: 'AED', chequeNo: '', chequeDate: '', ...extra });

test('Fix 695: a receipt with no saved description and no invoice link prints the design template', async () => {
  await withDb(async (sql) => {
    const row = { id: 'r-none', customer_id: 'c1', amount: 1780, discount_amount: 0, print_balances: { party: 8500, partyBefore: 10280 } };
    const text = await vp.voucherPrintDescription(sql, 'receipt', design, row, input());
    const [english, arabic] = text.split('\n');
    assert.equal(english, 'Payment received.', 'invoice placeholders are empty, the sentence still prints');
    assert.match(text, /Customer balance due: AED 8,500\.00\./);
    assert.ok(arabic && /[\u0600-\u06FF]/.test(text), 'the Arabic lines follow');
  });
});

test('Fix 695: a linked receipt names the invoice and its remaining balance; a balance below 1 is left out', async () => {
  await withDb(async (sql) => {
    await sql.query("insert into receipt_allocations values('a1','r1','i1',13000)");
    const snapshot = { party: 0.4, partyBefore: 13000.4, documents: { i1: { allocated: 13000, balance: 6000 } } };
    const row = { id: 'r1', customer_id: 'c1', amount: 13000, discount_amount: 0, print_balances: snapshot };
    const text = await vp.voucherPrintDescription(sql, 'receipt', design, row, input({ no: 'RV-0104' }));
    assert.match(text, /^Payment received against invoice 2026\/120\.\nRemaining invoice balance: 2026\/120 \(AED 6,000\.00\)\./);
    assert.doesNotMatch(text.split('\n').slice(0, 2).join('\n'), /Customer balance/);
    assert.doesNotMatch(text, /Customer balance due/);
  });
});

test('Fix 695: a saved description always wins, the switch off keeps it blank, a cheque is appended to the first line', async () => {
  await withDb(async (sql) => {
    const row = { id: 'r-none', customer_id: 'c1', amount: 100, discount_amount: 0, print_balances: { party: 5000 } };
    assert.equal(await vp.voucherPrintDescription(sql, 'receipt', design, row, input({ saved: 'Typed by the user' })), 'Typed by the user');
    assert.equal(await vp.voucherPrintDescription(sql, 'receipt', { ...design, useDefaultDescription: false }, row, input()), '');
    assert.equal(await vp.voucherPrintDescription(sql, 'receipt', undefined, row, input()), '');
    const cheque = await vp.voucherPrintDescription(sql, 'receipt', { ...design, descriptionArabic: false }, row, input({ method: 'CHEQUE', chequeNo: '000123', chequeDate: '2026-12-20' }));
    assert.match(cheque.split('\n')[0], /^Payment received.*000123/);
  });
});

test('Fix 695: a payment voucher uses the payment design and its bill and supplier wording', async () => {
  await withDb(async (sql) => {
    const payment = { useDefaultDescription: true, defaultDescription: 'Payment made{bill_reference}.\n{supplier_balance_details}' };
    const row = { id: 'p-none', supplier_id: 's1', amount: 500, discount_amount: 0, print_balances: { party: -2500 } };
    const text = await vp.voucherPrintDescription(sql, 'payment', payment, row, input({ no: 'PV-0001', party: 'Metro Supplies' }));
    assert.equal(text, 'Payment made.\nSupplier credit balance: AED 2,500.00.');
  });
});

test('Fix 695: the printed sheet shows the generated description under the same design as the preview', async () => {
  await withDb(async (sql) => {
    const row = { id: 'r-none', customer_id: 'c1', amount: 1780, discount_amount: 0, print_balances: { party: 8500, partyBefore: 10280 } };
    const description = await vp.voucherPrintDescription(sql, 'receipt', design, row, input());
    const settings = { company_name: 'Example Company LLC', currency: 'AED', invoice_lang: 'en', invoice_print_opts: '{}', invoice_doc_layouts: JSON.stringify({ on: false, vouchers: { receipt: design } }) };
    const doc = toSheet('receipt', { receiptNo: 'RV-0106', receiptDate: '2026-12-10', customerName: 'MAJID AL SHAMSI', amount: 1780, paymentMethod: 'CASH', cashAccount: '1002', description });
    const html = renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind: 'receipt', settings, doc }));
    assert.match(html, /Payment received\./);
    assert.match(html, /Customer balance due: AED 8,500\.00\./);
    // the account row follows the design tick: shown while ticked, gone when unticked, in print and in the preview alike
    assert.match(html, /Cash \/ bank account/);
    const off = { ...settings, invoice_doc_layouts: JSON.stringify({ on: false, vouchers: { receipt: { ...design, fields: { account: false } } } }) };
    assert.doesNotMatch(renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind: 'receipt', settings: off, doc })), /Cash \/ bank account/);
  });
});

test('Fix 695: every print path reads the description through the design, and the design preview matches', () => {
  const sales = read('src/lib/server/sales.ts');
  const purchases = read('src/lib/server/purchases.ts');
  assert.match(sales, /description: await voucherPrintDescription\(sql, "receipt", parseDocLayouts\(settings\.invoice_doc_layouts\)\.vouchers\?\.receipt,/);
  assert.match(purchases, /description: await voucherPrintDescription\(sql, "payment", parseDocLayouts\(settings\.invoice_doc_layouts\)\.vouchers\?\.payment,/);
  const page = read('src/routes/_authed/invoice-design.tsx');
  assert.match(page, /method: "Bank transfer", account: "1002"/, 'the sample voucher carries an account so its tick is visible in the preview');
  // Fix 775 reworded the note: it appears while the voucher design has unsaved changes
  assert.match(page, /Print and PDF use the saved design until you save these changes/);
  // Print, Print at office, Save PDF and WhatsApp PDF all read getPrintDoc and draw PrintSheet, as does the preview
  assert.match(read('src/routes/print.$kind.$id.tsx'), /getPrintDoc/);
  assert.match(read('src/components/print-preview-host.tsx'), /getPrintDoc/);
});
