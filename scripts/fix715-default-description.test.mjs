// Fix 715: Receipt and Payment screens: blank Description with a "Use default description" box that copies the default in; blank is filled on save.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import {
  descriptionToSave, followDefault, loadDefaultDesc, previewDefaultDescription, setDefaultTick, startDefaultDesc, typeDefaultDesc,
} from '../src/lib/voucher-default-text.ts';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const design = (on, extra = {}) => ({ useDefaultDescription: on, ...extra });
const base = { kind: 'receipt', party: 'Al Noor Trading', no: '', method: 'CASH', date: '2026-12-12', amount: 400, currency: 'AED', documents: [{ documentNo: 'INV-1042', remainingBalance: 1250 }], partyBalanceAfter: 3400 };

test('Fix 715: preview uses the voucher design template when its default is on, the plain wording otherwise, and is blank without a party', () => {
  const on = previewDefaultDescription({ ...base, design: design(true) });
  assert.match(on, /^Payment received from Al Noor Trading against invoice INV-1042\./);
  assert.match(on, /Remaining invoice balance: INV-1042 \(AED 1,250\.00\)\./);
  assert.match(on, /Customer balance due: AED 3,400\.00\./);
  assert.equal(previewDefaultDescription({ ...base, design: design(false) }), 'Receipt — Al Noor Trading');
  assert.equal(previewDefaultDescription({ ...base, kind: 'payment', party: 'Gulf Supplies', design: undefined }), 'Payment — Gulf Supplies');
  assert.equal(previewDefaultDescription({ ...base, party: '', design: design(true) }), '');
  const cheque = previewDefaultDescription({ ...base, design: design(false), chequeNo: '77', chequeDate: '2026-12-20' });
  assert.equal(cheque, 'Receipt — Al Noor Trading - Chq77 - 2026-12-20');
  const custom = previewDefaultDescription({ ...base, design: design(true, { defaultDescription: 'Received {amount} from {party_name}' }) });
  assert.equal(custom, 'Received AED 400.00 from Al Noor Trading');
});

test('Fix 715: the box starts ticked and blank; blank goes to the server, which fills the final default', () => {
  const s = startDefaultDesc(true);
  assert.deepEqual(s, { useDefault: true, text: '', copied: '' });
  assert.equal(descriptionToSave(s), '');
  // choosing a party does not fill anything by itself
  assert.equal(followDefault(s, 'Receipt — Al Noor'), s);
});

test('Fix 715: ticking copies the default; an unedited copy follows changes; unticking clears only an unedited copy', () => {
  let s = startDefaultDesc(true);
  s = setDefaultTick(s, false, 'A');
  assert.equal(s.useDefault, false);
  s = setDefaultTick(s, true, 'A');
  assert.deepEqual(s, { useDefault: true, text: 'A', copied: 'A' });
  assert.equal(descriptionToSave(s), '', 'an unedited copy is sent blank so the server builds the final text with the real number');
  s = followDefault(s, 'B');
  assert.equal(s.text, 'B');
  assert.equal(followDefault(s, 'B'), s);
  s = followDefault(s, '');
  assert.equal(s.text, '', 'party removed: the copy goes too');
  s = setDefaultTick(s, true, 'C');
  s = typeDefaultDesc(s, 'C plus my words');
  assert.equal(descriptionToSave(s), 'C plus my words');
  assert.equal(followDefault(s, 'D').text, 'C plus my words', 'an edited copy no longer follows');
  assert.equal(setDefaultTick(s, false, 'C').text, 'C plus my words', 'unticking keeps edited text');
  assert.equal(setDefaultTick(setDefaultTick(startDefaultDesc(true), true, 'C'), false, 'C').text, '', 'unticking clears an unedited copy');
  const typed = typeDefaultDesc(startDefaultDesc(false), 'my own');
  assert.equal(setDefaultTick(typed, true, 'C').text, 'my own', 'ticking never wipes text the user typed');
  assert.equal(descriptionToSave(typeDefaultDesc(startDefaultDesc(false), '  hello  ')), 'hello');
});

test('Fix 715: after a save the server text is shown and no longer follows; a saved voucher loads blank when it has no text', () => {
  const copied = setDefaultTick(startDefaultDesc(true), true, 'A');
  const saved = loadDefaultDesc(copied, 'Payment received from Al Noor Trading against invoice INV-1042.');
  assert.equal(saved.copied, '');
  assert.equal(followDefault(saved, 'Z'), saved);
  const loaded = startDefaultDesc(false, '');
  assert.equal(loaded.useDefault, false);
  assert.equal(descriptionToSave(loaded), '');
});

function load(file, mocks = {}) {
  const code = ts.transpileModule(read(file), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console, Error, Promise, require(name) {
    if (name in mocks) return mocks[name];
    if (name === '@/lib/app-db') return { asStr: (x) => String(x ?? ''), asNum: (x) => Number(x || 0), asDate: (x) => String(x || '').slice(0, 10) };
    if (name === '@/lib/utils') return { formatDate: (x) => String(x || '') };
    if (name.startsWith('@/') || name.startsWith('.')) {
      let next = name.startsWith('@/') ? 'src/' + name.slice(2) : path.join(path.dirname(file), name);
      if (!path.extname(next)) next += fs.existsSync(path.join(root, next + '.ts')) ? '.ts' : '.tsx';
      return load(next, mocks);
    }
    return require(name);
  } });
  return mod.exports;
}

test('Fix 715: the server fills a blank new voucher even when the design default is off, and builds the template when it is on', async () => {
  const vp = load('src/lib/server/voucher-print.ts', { '@/lib/money': load('src/lib/money.ts') });
  const updates = [];
  const sql = { query: async (text, params) => { if (/^update/.test(text)) updates.push([text, params]); return []; } };
  const input = { id: 'r1', no: 'RV-0007', party: 'Al Noor Trading', partyId: 'c1', linkedId: null, amount: 400, discount: 0, date: '2026-12-12', method: 'CASH', currency: 'AED', chequeNo: '', chequeDate: '', snapshot: { party: 100, documents: [] } };
  const off = await vp.saveVoucherDefaultDescription(sql, 'receipt', { useDefaultDescription: false }, input);
  assert.equal(off, 'Receipt RV-0007 — Al Noor Trading');
  assert.match(updates[0][0], /update receipts set description/);
  const none = await vp.saveVoucherDefaultDescription(sql, 'payment', undefined, { ...input, no: 'PV-0003', party: 'Gulf Supplies', chequeNo: '5', chequeDate: '2026-12-20' });
  assert.equal(none, 'Payment PV-0003 — Gulf Supplies - Chq5 - 2026-12-20');
  assert.match(updates[1][0], /update vendor_payments set description/);
});

test('Fix 715: the four screens and the servers use the new box', () => {
  for (const f of ['src/routes/_authed/receipts/new.tsx', 'src/routes/_authed/vendor-payments/new.tsx']) {
    const s = read(f);
    assert.match(s, /startDefaultDesc\(true\)/, f);
    assert.match(s, /<DefaultDescriptionField state=\{descState\}/, f);
    assert.match(s, /description: descriptionToSave\(descState\)/, f);
    assert.doesNotMatch(s, /useDescriptionDefault|autoDesc|Uses the voucher default if blank/, f);
    assert.match(s, /const stored = payload\.description \? storedVoucherDescription\(payload\.description, payload\.chqNo, payload\.chqDate\) : ""/, f);
  }
  for (const f of ['src/routes/_authed/receipts/$id.tsx', 'src/routes/_authed/vendor-payments/$id.tsx']) {
    const s = read(f);
    assert.match(s, /startDefaultDesc\(false\)/, f);
    assert.match(s, /setDescState\(startDefaultDesc\(false, d\.description \|\| ""\)\)/, f);
    assert.match(s, /<DefaultDescriptionField state=\{descState\}/, f);
    assert.doesNotMatch(s, /d\.description \|\| `(Receipt|Payment) /, f);
    assert.match(s, /const editDescription = descriptionToSave\(descState\) \|\| \(descriptionDesign\?\.useDefaultDescription === true \? "" : defaultPreview\)/, f);
  }
  for (const f of ['src/lib/server/sales.ts', 'src/lib/server/purchases.ts']) {
    assert.match(read(f), /const description = String\(data\.description \|\| ""\)\.trim\(\)\s*\? appendChequeToDescription\(/, f);
  }
  const field = read('src/components/default-description-field.tsx');
  assert.match(field, /Use default description/);
  assert.ok(field.indexOf('Use default description') < field.indexOf('label="Description"'), 'the box is above the field');
});
