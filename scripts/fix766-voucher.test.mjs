// Fix 766: a receipt saved as a "simple receipt" prints Total settlement only (no discount rows, words for the settlement).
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
const { VoucherPrintSheet, planVoucherPages } = load('src/components/voucher-print.tsx', common);
const settings = { company_name: 'Example Co', address: 'Example street', phone: '0500000000', email: 'a@example.test', currency: 'AED', invoice_lang: 'en', invoice_print_opts: '{}', invoice_accent: '#174264' };
const receipt = (extra = {}) => toSheet('receipt', {
  receiptNo: 'RV-0116', receiptDate: '2026-12-15', customerName: 'Muhammad', amount: 1700, discountAmount: 100,
  paymentMethod: 'CASH', cashAccount: '1002', description: 'Payment received against invoice 2026/126.', allocations: [], ...extra,
});
const markup = (kind, doc, s = settings) => renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind, settings: s, doc }));

test('Fix 766: a normal receipt with a discount still shows the discount rows and Amount received', () => {
  const html = markup('receipt', receipt());
  assert.match(html, /Settlement discount/);
  assert.match(html, /Total settlement/);
  assert.match(html, /Amount received/);
  assert.match(html, /One Thousand Seven Hundred Dirhams Only/);
  assert.match(html, /Includes settlement discount/);
});

test('Fix 766: a simple receipt shows only Total settlement and the words follow it', () => {
  const html = markup('receipt', receipt({ simpleReceipt: true }));
  assert.doesNotMatch(html, /Settlement discount/);
  assert.doesNotMatch(html, /Includes settlement discount/);
  assert.doesNotMatch(html, /Amount received/);
  assert.equal((html.match(/Total settlement/g) || []).length, 1, 'one settlement line');
  assert.match(html, /1,800\.00/);
  assert.doesNotMatch(html, /1,700\.00/, 'the cash figure is not printed');
  assert.match(html, /One Thousand Eight Hundred Dirhams Only/);
  assert.doesNotMatch(html, /Seven Hundred/);
});

test('Fix 766: the tick does nothing without a discount, and never changes a payment voucher', () => {
  const none = markup('receipt', receipt({ simpleReceipt: true, discountAmount: 0 }));
  assert.match(none, /Amount received/);
  assert.doesNotMatch(none, /Total settlement/);
  const pay = toSheet('payment', { paymentNo: 'PV-1', paymentDate: '2026-12-15', supplierName: 'S', amount: 500, discountAmount: 50, paymentMethod: 'CASH', cashAccount: '1002', simpleReceipt: true, allocations: [] });
  const html = markup('payment', pay);
  assert.match(html, /Settlement discount/);
  assert.match(html, /Amount paid/);
});

test('Fix 766: Arabic labels follow in a bilingual receipt, and the page plan still works', () => {
  const both = { ...settings, invoice_lang: 'both' };
  const doc = receipt({ simpleReceipt: true });
  const html = markup('receipt', doc, both);
  assert.match(html, /Total settlement \/ إجمالي التسوية/);
  assert.doesNotMatch(html, /خصم التسوية/);
  assert.ok(planVoucherPages(both, doc, 'receipt').length >= 1);
});

test('Fix 769: copy 1 simple and the later copies normal come from the same saved receipt', () => {
  const saved = receipt({ simpleReceipt: true });
  assert.equal(saved.voucher.simple, true);
  // what the preview and the print frame (?simple=0) do for copies 2..N
  const normal = { ...saved, voucher: { ...saved.voucher, simple: false } };
  const first = markup('receipt', saved);
  const later = markup('receipt', normal);
  assert.doesNotMatch(first, /Settlement discount/);
  assert.match(later, /Settlement discount/);
  assert.match(later, /Amount received/);
  assert.match(later, /One Thousand Seven Hundred Dirhams Only/);
  assert.equal(saved.voucher.simple, true, 'the saved receipt is not changed by drawing a copy');
});

// Fix 769: stamp and signature picture switch separately; "Customer copy" mark on the simple receipt.
const withDesign = (design, extra = {}) => ({
  ...settings,
  stamp_url: 'data:image/png;base64,STAMPPIC', signature_url: 'data:image/png;base64,SIGNPIC', show_stamp_on_pdf: true,
  invoice_doc_layouts: JSON.stringify({ vouchers: { receipt: { enabled: true, ...design }, payment: { enabled: true, ...design } } }),
  ...extra,
});
test('Fix 769: stamp only, signature only, both and none', () => {
  const html = (design) => markup('receipt', receipt(), withDesign(design));
  const both = html({});
  assert.match(both, /STAMPPIC/); assert.match(both, /SIGNPIC/);
  const stampOnly = html({ showSignature: false });
  assert.match(stampOnly, /STAMPPIC/); assert.doesNotMatch(stampOnly, /SIGNPIC/);
  const signOnly = html({ showStamp: false });
  assert.doesNotMatch(signOnly, /STAMPPIC/); assert.match(signOnly, /SIGNPIC/);
  assert.doesNotMatch(signOnly, /margin-inline-start:-8mm/, 'a signature without a stamp is not pulled over an empty stamp');
  const none = html({ showStamp: false, showSignature: false });
  assert.doesNotMatch(none, /STAMPPIC|SIGNPIC/);
  assert.match(none, /Authorized Signature/, 'the signature line stays');
  assert.match(markup('payment', receipt(), withDesign({ showStamp: false })), /SIGNPIC/);
});
test('Fix 769: the Customer copy mark prints top right on a simple receipt only, when switched on', () => {
  const simple = receipt({ simpleReceipt: true });
  assert.match(markup('receipt', simple, withDesign({ customerCopy: true })), /data-customer-copy[^>]*>Customer copy</);
  assert.match(markup('receipt', simple, withDesign({ customerCopy: true, customerCopyText: 'Client copy' })), /Client copy/);
  assert.doesNotMatch(markup('receipt', simple, withDesign({})), /data-customer-copy/, 'off by default');
  assert.doesNotMatch(markup('receipt', receipt(), withDesign({ customerCopy: true })), /data-customer-copy/, 'the normal copies carry no mark');
  assert.doesNotMatch(markup('payment', simple, withDesign({ customerCopy: true })), /data-customer-copy/, 'receipts only');
});

test('Fix 769: a receipt can have its own signature picture, a creating user\'s own signature still wins', () => {
  const own = 'data:image/png;base64,RECEIPTSIGN';
  const html = markup('receipt', receipt(), withDesign({ signatureUrl: own }));
  assert.match(html, /RECEIPTSIGN/);
  assert.doesNotMatch(html, /SIGNPIC/, 'the invoice signature is replaced on this voucher');
  const user = markup('receipt', receipt(), withDesign({ signatureUrl: own }, { signature_url: 'data:image/png;base64,USERSIGN', signature_user_own: true }));
  assert.match(user, /USERSIGN/);
  assert.doesNotMatch(user, /RECEIPTSIGN/);
  assert.match(markup('receipt', receipt(), withDesign({})), /SIGNPIC/, 'without its own picture the invoice signature is used');
  assert.doesNotMatch(markup('receipt', receipt(), withDesign({ signatureUrl: own, showSignature: false })), /RECEIPTSIGN/, 'the signature switch still turns it off');
});

// Fix 783: stamp, signature and own signature picture work for receipts AND payment vouchers even while 'Enable custom design' is off.
test('Fix 783: stamp and signature switches work without the custom design, on receipts and payment vouchers', () => {
  const off = (design, extra = {}) => withDesign({ enabled: false, ...design }, {
    invoice_doc_layouts: JSON.stringify({ vouchers: { receipt: { enabled: false, ...design }, payment: { enabled: false, ...design } } }), ...extra });
  for (const kind of ['receipt', 'payment']) {
    const doc = receipt();
    const both = markup(kind, doc, off({}));
    assert.match(both, /STAMPPIC/); assert.match(both, /SIGNPIC/);
    const stampOff = markup(kind, doc, off({ showStamp: false }));
    assert.doesNotMatch(stampOff, /STAMPPIC/, `${kind}: stamp off`); assert.match(stampOff, /SIGNPIC/);
    const signOff = markup(kind, doc, off({ showSignature: false }));
    assert.match(signOff, /STAMPPIC/); assert.doesNotMatch(signOff, /SIGNPIC/, `${kind}: signature off`);
    const own = markup(kind, doc, off({ signatureUrl: 'data:image/png;base64,OWNSIGN' }));
    assert.match(own, /OWNSIGN/, `${kind}: own picture`); assert.doesNotMatch(own, /SIGNPIC/);
  }
});

// Fix 784: the signature picture uploaded for receipts also prints on payment vouchers, unless they have their own.
test('Fix 784: the receipt signature picture is used on payment vouchers too', () => {
  const lay = (receiptSign, paymentSign) => withDesign({}, { invoice_doc_layouts: JSON.stringify({ vouchers: {
    receipt: { enabled: false, ...(receiptSign ? { signatureUrl: receiptSign } : {}) },
    payment: { enabled: false, ...(paymentSign ? { signatureUrl: paymentSign } : {}) } } }) });
  const r = 'data:image/png;base64,RCPTSIGN', p = 'data:image/png;base64,PAYSIGN';
  assert.match(markup('payment', receipt(), lay(r)), /RCPTSIGN/);
  assert.match(markup('payment', receipt(), lay(r, p)), /PAYSIGN/);
  assert.doesNotMatch(markup('payment', receipt(), lay(r, p)), /RCPTSIGN/);
  assert.match(markup('payment', receipt(), lay()), /SIGNPIC/, 'none uploaded = the invoice signature');
  assert.doesNotMatch(markup('receipt', receipt(), lay(undefined, p)), /PAYSIGN/, 'a payment picture never goes to receipts');
});
