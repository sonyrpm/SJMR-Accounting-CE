// Fix 772: the professional voucher look (own switch, off by default): amount box, payment strip, status chips, prepared-by line, footer.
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

test('Fix 772: the professional look is off by default and the earlier look is unchanged', () => {
  const off = bodyOf(markup('receipt', rec()));
  assert.doesNotMatch(off, /voucher-pro\b|voucher-amountbox|voucher-strip|voucher-chip|voucher-prepared|Thank you for your payment/);
  assert.equal(parseVoucherDesign({ professional: false }).professional, undefined);
  assert.equal(parseVoucherDesign({ professional: true }).professional, true);
  const on = bodyOf(pro('receipt', rec()));
  assert.match(on, /voucher-pro/);
  assert.match(on, /class="voucher-amountbox"/);
});

test('Fix 772: amount box, tax numbers, payment strip, chips, prepared by and footer', () => {
  const html = bodyOf(pro('receipt', rec()));
  assert.match(html, /TRN: <span dir="ltr">100123456700003<\/span>/, 'company tax number');
  assert.match(html, /CA004 · TRN 100987654300003/, 'party code and tax number');
  assert.match(html, /class="voucher-strip"/);
  for (const text of ['001245', 'ADCB', '20/12/2026']) assert.ok(html.includes(text), text);
  assert.match(html, /PART PAID/);
  assert.match(html, />PAID</);
  assert.match(html, /Prepared by: Accounts · 15\/12\/2026 \d\d:\d\d/);
  assert.match(html, /Thank you for your payment\. This is a computer generated receipt\./);
  assert.match(html, /Invoice Balance/, 'balance column is on in the professional look');
  const own = pro('receipt', rec(), { showFooter: true, footer: 'Own footer text', enabled: true });
  assert.match(own, /Own footer text/);
  assert.doesNotMatch(own, /Thank you for your payment/);
});

test('Fix 772: payment voucher wording and empty rows left out', () => {
  const html = bodyOf(pro('payment', payment({ allocations: alloc(1) })));
  assert.match(html, /Paid to/);
  assert.match(html, /Amount paid/);
  assert.match(html, /This is a computer generated payment voucher\./);
  assert.doesNotMatch(html, /Amount received/);
  assert.doesNotMatch(html, /voucher-na/, 'no n/a rows');
  const noBalances = pro('receipt', rec({ allocations: [{ ...alloc(1)[0], remainingBalance: undefined }] }), { fields: { partyBefore: true, partyBalance: true }, enabled: true });
  assert.doesNotMatch(noBalances.replace(/<style>[\s\S]*?<\/style>/, ''), /Customer balance (before|after) posting/);
  const against = pro('receipt', rec({ allocations: alloc(2), amount: 200, discountAmount: 0 }));
  assert.doesNotMatch(against, />Against account</, 'zero against-account row is left out');
});

test('Fix 772: simple receipt and discount in the professional look', () => {
  const normal = pro('receipt', rec({ discountAmount: 100, amount: 1700 }));
  assert.match(normal, /Amount received/);
  assert.match(normal, /Settlement discount/);
  assert.match(normal, /1,700\.00/);
  const simple = pro('receipt', rec({ discountAmount: 100, amount: 1700, simpleReceipt: true }));
  assert.doesNotMatch(simple, /Settlement discount/);
  assert.match(simple, /Total settlement/);
  assert.match(simple, /1,800\.00/);
  assert.doesNotMatch(simple, /Amount received/);
});

test('Fix 772: server data carries who prepared the voucher and wiring', () => {
  const sales = fs.readFileSync(path.join(root, 'src/lib/server/sales.ts'), 'utf8');
  const purchases = fs.readFileSync(path.join(root, 'src/lib/server/purchases.ts'), 'utf8');
  assert.match(sales, /preparedBy: r\.created_by \? asStr\(r\.created_by\)/);
  assert.match(purchases, /preparedBy: r\.created_by \? asStr\(r\.created_by\)/);
  const doc = rec();
  assert.equal(doc.voucher.preparedBy, 'Accounts');
  const card = fs.readFileSync(path.join(root, 'src/components/voucher-design-card.tsx'), 'utf8');
  assert.match(card, /aria-label="Professional look"/);
});

test('Fix 772: professional pages never run past the page (real Chromium, English, both, Arabic)', { skip: BROWSER_SKIP }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await page.emulateMedia({ media: 'print' });
    for (const lang of ['en', 'both', 'ar']) for (const n of [1, 12, 24, 40]) for (const disc of [0, 100]) {
      const doc = rec({ allocations: alloc(n), amount: n * 100 - disc, discountAmount: disc, partyBefore: 9000, partyBalance: 3000, customerAddress: 'Long address line one, building 4, street 12, Dubai', description: 'Payment received. '.repeat(disc ? 10 : 3) });
      const html = pro('receipt', doc, { fields: { partyBefore: true, partyBalance: true }, enabled: true }, { invoice_lang: lang });
      await page.setContent('<!doctype html><meta charset=utf-8><body style="margin:0">' + html + '</body>');
      const bad = await page.evaluate(() => [...document.querySelectorAll('article')].map((a) => {
        const box = a.getBoundingClientRect();
        const foot = a.querySelector('.voucher-pro-foot');
        const limit = foot ? foot.getBoundingClientRect().top - box.top : 1082;
        const bottom = Math.max(...[...a.children].filter((c) => !c.classList.contains('voucher-pro-foot') && !c.classList.contains('px-footer')).map((c) => c.getBoundingClientRect().bottom - box.top));
        return [Math.round(box.height), Math.round(bottom), Math.round(limit)];
      }).filter((v) => v[0] > 1124 || v[1] > v[2] - 2));
      if (process.env.DUMP_772 && bad.length) (await import('node:fs')).writeFileSync(process.env.DUMP_772, '<!doctype html><meta charset=utf-8><body style="margin:0">' + html + '</body>');
      assert.equal(bad.length, 0, `${lang} ${n} rows discount ${disc}: ${JSON.stringify(bad)}`);
    }
  } finally {
    await browser.close();
  }
});

test('Fix 772: Arabic can be switched off on a voucher (English only), the company language is the default', () => {
  assert.equal(parseVoucherDesign({ english: true }).english, true);
  assert.equal(parseVoucherDesign({}).english, undefined);
  for (const kind of ['receipt', 'payment']) for (const extra of [{}, { professional: true }]) {
    const make = kind === 'receipt' ? rec() : payment({ allocations: alloc(2) });
    const mk = (design) => bodyOf(markup(kind, make, { ...settings, invoice_lang: 'both', invoice_doc_layouts: JSON.stringify({ on: true, vouchers: { [kind]: { enabled: false, ...extra, ...design } } }) }));
    assert.match(mk({}), /[؀-ۿ]/, 'the company language "both" prints Arabic by default');
    const english = mk({ english: true });
    assert.doesNotMatch(english, /[؀-ۿ]/, `${kind}: no Arabic letters when switched off`);
    assert.match(english, kind === 'receipt' ? /RECEIPT VOUCHER/ : /PAYMENT VOUCHER/);
  }
  const card = fs.readFileSync(path.join(root, 'src/components/voucher-design-card.tsx'), 'utf8');
  assert.match(card, /aria-label="Follow company print language"/);
});

test('Fix 773: a receipt has no customer signature; Approved by takes its place, a payment keeps Received by with Approved by in the middle', () => {
  assert.equal(parseVoucherDesign({ approvedBy: true }).approvedBy, true);
  assert.equal(parseVoucherDesign({}).approvedBy, undefined);
  const withBox = (kind, design = {}, s = {}) => bodyOf(markup(kind, kind === 'receipt' ? rec() : payment({ allocations: alloc(1) }), { ...settings, ...s, invoice_doc_layouts: JSON.stringify({ on: true, vouchers: { [kind]: { enabled: false, ...design } } }) }));
  // receipt: never a customer signature, even when the invoice design ticks it
  for (const design of [{}, { approvedBy: true }]) {
    const html = withBox('receipt', design, { invoice_print_opts: JSON.stringify({ signCustomer: true, signCompany: true }) });
    assert.doesNotMatch(html, /Customer signature|توقيع العميل/);
    assert.match(html, /Authorized/);
  }
  const rcpt = withBox('receipt', { approvedBy: true }, { invoice_print_opts: JSON.stringify({ signCustomer: true, signCompany: true }) });
  assert.match(rcpt, /data-approved-by/);
  assert.ok(rcpt.search(/Approved by/) < rcpt.search(/Authorized/), 'approved by is on the left of the authorized signature');
  assert.doesNotMatch(rcpt, /grid-template-columns:1fr 1fr 1fr/, 'two boxes on a receipt');
  assert.doesNotMatch(withBox('receipt', {}), /Approved by/, 'off by default');
  // payment voucher: Received by | Approved by | Authorized
  const pay = withBox('payment', { approvedBy: true }, { invoice_print_opts: JSON.stringify({ signCustomer: true, signCompany: true }) });
  const order = [/Received by/, /Approved by/, /Authorized/].map((re) => pay.search(re));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], `payment order ${order}`);
  assert.match(pay, /grid-template-columns:1fr 1fr 1fr/);
  assert.doesNotMatch(withBox('payment', {}), /Approved by/);
  const ar = bodyOf(markup('receipt', rec(), { ...settings, invoice_lang: 'ar', invoice_doc_layouts: JSON.stringify({ on: true, vouchers: { receipt: { approvedBy: true } } }) }));
  assert.match(ar, /اعتمد من/);
  const card = fs.readFileSync(path.join(root, 'src/components/voucher-design-card.tsx'), 'utf8');
  assert.match(card, /aria-label="Approved by signature"/);
});
