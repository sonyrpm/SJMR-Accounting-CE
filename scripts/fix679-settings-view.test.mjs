// Fix 679: Settings search on every screen size (by setting, not only tab name), unsaved-changes guard and count,
// read-only tax calculation rules outside Developer, country-aware labels, and the company / this-PC scope note.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
const root = path.resolve(import.meta.dirname, '..');
const code = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/settings-view.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const words = { exports: {} }, mod = { exports: {} }; // settings-view takes plainWords from nav-menu
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/nav-menu.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module: words, exports: words.exports });
vm.runInNewContext(code, { module: mod, exports: mod.exports, require: () => words.exports });
const view = mod.exports;
const plain = (v) => JSON.parse(JSON.stringify(v));
const page = fs.readFileSync(path.join(root, 'src/routes/_authed/settings.tsx'), 'utf8');
const workspace = fs.readFileSync(path.join(root, 'src/components/settings-workspace.tsx'), 'utf8');
const navigation = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/settings-navigation.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const nav = { exports: {} };
vm.runInNewContext(navigation, { module: nav, exports: nav.exports });
const sections = nav.exports.SETTINGS_SECTIONS;
const ids = (q) => plain(view.matchSettingsSections(sections, q).map((s) => s.id));

test('search finds the tab by the setting inside it', () => {
  assert.deepEqual(ids('TRN'), ['company']);
  assert.deepEqual(ids('coh'), []);
  assert.ok(ids('rounding').includes('tax'));
  assert.ok(ids('prefix').includes('numbering'));
  assert.ok(ids('backup').includes('backup'));
  assert.deepEqual(ids('menu size'), ['ui']);
  assert.deepEqual(ids('employee prefix'), ['numbering']);
  assert.deepEqual(ids('e-invoicing iban'), ['einvoicing']);
  assert.equal(ids('').length, sections.length);
  assert.deepEqual(ids('nothing-like-this'), []);
});

test('every Settings tab has search words', () => {
  const tabIds = sections.map(({ id }) => id);
  assert.ok(tabIds.length >= 10);
  for (const id of tabIds) assert.ok(view.SETTINGS_SEARCH_WORDS[id], id);
});

test('tax calculation summary: not set = line rounding Off, incl. 2dp On; warning only with e-invoicing on', () => {
  const blank = view.taxCalcSummary({});
  assert.equal(blank[0].value, 'Off');
  assert.equal(blank[1].value, 'On');
  assert.equal(blank[0].warning, undefined);
  assert.equal(view.taxCalcSummary({ vat_line_rounding: true })[0].warning, undefined);
  assert.match(view.taxCalcSummary({ vat_line_rounding: true, einvoice_enabled: true })[0].warning, /0\.02/);
  assert.equal(view.taxCalcSummary({ incl_vat_rate_2dp: false })[1].value, 'Off');
  assert.equal(view.taxCalcSummary(null).length, 2);
});

test("search opens voucher design and specific fields, respecting section visibility", () => {
  const context = { desktop: true, noTax: false };
  assert.equal(view.setupSearchResults(sections, "voucher design", context)[0].section, "voucher");
  assert.equal(view.setupSearchResults(sections, "bank details", context)[0].anchor, "invoice-bank-details");
  assert.ok(view.setupSearchResults(sections, "backup folder", context).some((r) => r.anchor === "backup-folder"));
  assert.ok(!view.setupSearchResults(sections.filter(({ id }) => id !== "voucher"), "voucher design", context).some((r) => r.section === "voucher"));
  assert.ok(!view.setupSearchResults(sections.filter((s) => s.id !== "tax"), "tax rates", context).some((r) => r.section === "tax"));
});

test('e-invoicing search has one destination for provider, registration and portal settings', () => {
  const context = { desktop: true, noTax: false };
  for (const terms of ['AZDAN Sandbox', 'seller IBAN', 'sender Peppol ID', 'WhiteBooks portal', 'e-way bill']) {
    assert.equal(view.setupSearchResults(sections, terms, context)[0]?.section, 'einvoicing', terms);
  }
  assert.equal(view.setupSearchResults(sections.filter(({ id }) => id !== 'einvoicing'), 'AZDAN Sandbox', context).length, 0);
});
