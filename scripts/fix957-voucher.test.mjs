// Fix 957: a receipt or payment voucher prints the tax kept back apart from the settlement discount.
import assert from 'node:assert/strict';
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
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file.replace(/\.mjs$/, '.ts'), compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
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
const { VoucherPrintSheet, planVoucherPages, simpleVoucher } = load('src/components/voucher-print.tsx', common);
const settings = { company_name: 'Example Co', address: 'Example street', phone: '0500000000', email: 'a@example.test', currency: 'AED', invoice_lang: 'en', invoice_print_opts: '{}', invoice_accent: '#174264' };
const receipt = (extra = {}) => toSheet('receipt', {
  receiptNo: 'RV-0116', receiptDate: '2026-12-15', customerName: 'Muhammad', amount: 1700, discountAmount: 100,
  paymentMethod: 'CASH', cashAccount: '1002', description: 'Payment received against invoice 2026/126.', allocations: [], ...extra,
});
const markup = (kind, doc, s = settings) => renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind, settings: s, doc }));

const WHT = { id: 'w1', name: 'Withholding tax', pct: 2, amount: 20, cert: 'WH-55' };

test('Fix 957: tax kept back alone is no discount: its own row, its certificate, the settlement and the cash', () => {
  const doc = receipt({ amount: 1140, discountAmount: 20, withheld: [WHT] });
  const html = markup('receipt', doc);
  assert.match(html, /Withholding tax 2% kept back/);
  assert.match(html, /Certificate.*WH-55/);
  assert.match(html, /Total settlement/);
  assert.match(html, /1,160\.00/);
  assert.match(html, /Amount received/);
  assert.doesNotMatch(html, /[Ss]ettlement discount/);
  assert.equal(simpleVoucher({ ...doc, voucher: { ...doc.voucher, simple: true } }), false, 'nothing to hide without a discount');
});

test('Fix 957: with a discount both rows show; the simple receipt hides the discount only', () => {
  const both = markup('receipt', receipt({ amount: 1100, discountAmount: 60, withheld: [WHT] }));
  assert.match(both, /Settlement discount[\s\S]{0,200}40\.00/);
  assert.match(both, /Withholding tax 2% kept back[\s\S]{0,260}20\.00/);
  const simple = markup('receipt', receipt({ amount: 1100, discountAmount: 60, withheld: [WHT], simpleReceipt: true }));
  assert.doesNotMatch(simple, /[Ss]ettlement discount/);
  assert.match(simple, /Withholding tax 2% kept back/);
  assert.equal((simple.match(/Total settlement/g) || []).length, 1);
  assert.doesNotMatch(simple, /40\.00/);
});

test('Fix 957: the payment voucher says it too, and a voucher without tax kept back prints as before', () => {
  const pay = (extra = {}) => toSheet('payment', { paymentNo: 'PV-1', paymentDate: '2026-12-15', supplierName: 'S', amount: 490, discountAmount: 10, paymentMethod: 'CASH', cashAccount: '1002', allocations: [], ...extra });
  assert.match(markup('payment', pay({ withheld: [{ ...WHT, amount: 10, cert: '' }] })), /Withholding tax 2% kept back/);
  assert.equal(markup('payment', pay({ withheld: [] })), markup('payment', pay()));
  assert.ok(planVoucherPages(settings, pay({ withheld: [WHT, { ...WHT, name: 'Second' }] }), 'payment').length === 1);
});
