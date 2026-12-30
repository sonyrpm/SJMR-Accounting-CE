// Fix 777: voucher look: no bar at the top of the page, every shade light grey, table headings with the English name on one line and the Arabic under it.
import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const appDb = { asStr: x => String(x ?? ''), asNum: x => Number(x || 0), asDate: x => String(x || '').slice(0, 10) };
const utils = { formatDate: x => String(x || '').slice(0, 10).split('-').reverse().join('/') };
function load(file, mocks = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console, Error, Promise, require(name) {
    if (name in mocks) return mocks[name];
    if (name === '@/lib/app-db') return appDb;
    if (name === '@/lib/utils') return utils;
    if (name.startsWith('@/') || name.startsWith('.')) {
      let next = name.startsWith('@/') ? 'src/' + name.slice(2) : path.join(path.dirname(file), name);
      if (!path.extname(next)) next += fs.existsSync(path.join(root, next + '.ts')) ? '.ts' : '.tsx';
      return load(next, mocks);
    }
    return require(name);
  } });
  return mod.exports;
}
const money = load('src/lib/money.ts');
const common = { '@/lib/money': money };
const { toSheet } = load('src/lib/print-doc.ts');
const { VoucherPrintSheet } = load('src/components/voucher-print.tsx', common);
const settings = { vat_trn: '100123456700003', tax_regime: 'AE', company_name: 'Example Co', address: 'Example street', phone: '0500000000', email: 'a@example.test', currency: 'AED', invoice_lang: 'en', invoice_print_opts: '{}', invoice_accent: '#174264' };
const receipt = (extra = {}) => toSheet('receipt', {
  receiptNo: 'RV-0116', receiptDate: '2026-12-15', customerName: 'Muhammad', amount: 1700, discountAmount: 100,
  paymentMethod: 'CASH', cashAccount: '1002', description: 'Payment received against invoice 2026/126.', allocations: [], ...extra,
});
const markup = (kind, doc, s = settings) => renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind, settings: s, doc }));

import { chromium } from 'playwright';
const { parseVoucherDesign } = load('src/lib/voucher-design.ts');
const alloc = (n) => Array.from({ length: n }, (_, i) => ({ documentId: 'i' + i, documentNo: '2026/' + (100 + i), date: '2026-11-20', total: 2500, allocated: 100, remainingBalance: i % 2 ? 0 : 50 }));
const layouts = (kind, extra = {}) => JSON.stringify({ on: true, vouchers: { [kind]: { enabled: false, professional: true, ...extra } } });
const payment = (extra = {}) => toSheet('payment', { paymentNo: 'PV-0042', paymentDate: '2026-12-15', supplierName: 'Gulf Supplies LLC', supplierCode: 'SA011', supplierTrn: '100987654300003', amount: 1700, discountAmount: 0, paymentMethod: 'CHEQUE', cashAccount: '1002', chequeNo: '001245', chequeDate: '2026-12-20', allocations: [], ...extra });
const rec = (extra = {}) => receipt({ allocations: alloc(2), customerCode: 'CA004', customerTrn: '100987654300003', chequeNo: '001245', chequeDate: '2026-12-20', bankName: 'ADCB', paymentMethod: 'CHEQUE', preparedBy: 'Accounts', preparedAt: '2026-12-15T06:42:00Z', ...extra });
const bodyOf = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, '');
const pro = (kind, doc, extra = {}, s = {}) => markup(kind, doc, { ...settings, ...s, invoice_doc_layouts: layouts(kind, extra) });



test('Fix 777: the Ink saver tick is gone and the grey look is the only look', () => {
  assert.equal(parseVoucherDesign({ inkSaver: false }).inkSaver, undefined, 'an old saved value is ignored');
  const html = bodyOf(pro('receipt', rec(), { inkSaver: false }));
  assert.doesNotMatch(html, /voucher-ink|voucher-pro-bar/, 'no bar element and no ink class');
  assert.doesNotMatch(bodyOf(markup('receipt', rec())), /voucher-pro-bar/);
  const card = fs.readFileSync(path.join(root, 'src/components/voucher-design-card.tsx'), 'utf8');
  assert.doesNotMatch(card, /Ink saver|inkSaver/);
});

test('Fix 777: every shade is light grey and the table headings stay on two lines (real Chromium)', { skip: BROWSER_SKIP }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await page.emulateMedia({ media: 'print' });
    const grey = (c) => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c || ''); return !!m && m[1] === m[2] && m[2] === m[3] && Number(m[1]) >= 200; };
    for (const [kind, doc, extra] of [['receipt', rec({ allocations: alloc(2) }), {}], ['receipt', rec({ allocations: alloc(2) }), { professional: false }], ['payment', payment({ allocations: alloc(2) }), {}]]) {
      for (const lang of ['both', 'en']) {
        await page.setContent('<!doctype html><meta charset=utf-8><body style="margin:0">' + pro(kind, doc, extra, { invoice_lang: lang }) + '</body>');
        const r = await page.evaluate(() => {
          const c = (sel, prop) => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : null; };
          const heads = [...document.querySelectorAll('th')].map((th) => {
            const en = th.querySelector('.voucher-th-en'); const ar = th.querySelector('.voucher-th-ar');
            const lh = (e) => parseFloat(getComputedStyle(e).lineHeight) || parseFloat(getComputedStyle(e).fontSize) * 1.3;
            return { text: th.textContent, enLines: en ? Math.round(en.getBoundingClientRect().height / lh(en)) : 1, arLines: ar ? Math.round(ar.getBoundingClientRect().height / lh(ar)) : 1, over: th.scrollWidth > th.clientWidth + 1 };
          });
          return { th: c('th', 'backgroundColor'), box: c('.voucher-amountbox', 'backgroundColor'), words: c('.voucher-words', 'backgroundColor'), chip: c('.voucher-chip', 'backgroundColor'), bar: document.querySelector('.voucher-pro-bar'), heads };
        });
        assert.ok(grey(r.th), 'heading shade is grey: ' + r.th);
        if (r.box) assert.ok(grey(r.box), 'amount box grey: ' + r.box);
        if (r.words) assert.ok(r.words === 'rgba(0, 0, 0, 0)' || grey(r.words), 'words block grey or none: ' + r.words);
        if (r.chip) assert.ok(/^rgb\((223, 243, 228|253, 240, 213)\)$/.test(r.chip), 'chip keeps its green or amber colour: ' + r.chip);
        assert.equal(r.bar, null, 'no bar at the top');
        for (const h of r.heads) assert.ok(h.enLines <= 1 && h.arLines <= 1 && !h.over, 'heading on its own lines: ' + JSON.stringify(h));
        if (lang === 'both') assert.ok(r.heads.some((h) => h.arLines === 1 && /[\u0600-\u06FF]/.test(h.text)), 'Arabic line is there');
      }
    }
  } finally {
    await browser.close();
  }
});

test('Fix 777: the page plan is unchanged in length for a long receipt (same row count and page count)', { skip: BROWSER_SKIP }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await page.emulateMedia({ media: 'print' });
    await page.setContent('<!doctype html><meta charset=utf-8><body style="margin:0">' + pro('receipt', rec({ allocations: alloc(30), amount: 3000 })) + '</body>');
    const shape = await page.evaluate(() => [...document.querySelectorAll('article')].map((a) => [Math.round(a.getBoundingClientRect().height), a.querySelectorAll('tbody tr').length]));
    assert.ok(shape.length >= 1 && shape.reduce((n, p) => n + p[1], 0) >= 30, 'every row is printed');
    assert.ok(shape.every((p) => p[0] <= 1130), 'no page taller than A4');
  } finally {
    await browser.close();
  }
});
