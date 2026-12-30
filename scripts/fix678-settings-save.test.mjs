// Fix 678: Settings saves only the changed keys (no stale whole-page overwrite) and every settings change gets one audit row
// with old and new values; secret-like values are hidden. The "admin / admin" hint is gone from Settings.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, console, require(name) {
    if (name.startsWith('./')) return load(path.join(path.dirname(file), name + '.ts'));
    return require(name);
  } });
  return mod.exports;
}
const save = load('src/lib/settings-save.ts');
const audit = load('src/lib/settings-audit.ts');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));

test('a Company Profile save sends only the changed field, not the old invoice design or logo', () => {
  const values = { company_name: 'A', address: 'New street', invoice_print_opts: '{"old":true}', invoice_design: 'tally', logo_url: 'data:old', module_flags: '{}' };
  assert.deepEqual(plain(save.settingsSavePayload(['address'], values, { cohAllowed: true })), { address: 'New street' });
});

test('Developer switches are never sent and COH keys are dropped when COH is off', () => {
  const values = { module_flags: '{}', export_admin_flags: '{}', coh_enabled: true, coh_xlsx_path: 'a.xlsx', phone: '1' };
  assert.deepEqual(plain(save.settingsSavePayload(Object.keys(values), values, { cohAllowed: false })), { phone: '1' });
  assert.equal(save.touchesCohCheck({ cash_accounts: 'Cash' }), true);
  assert.equal(save.touchesCohCheck({ phone: '1' }), false);
  assert.deepEqual(plain(save.settingsSavePayload(['missing_key'], values, { cohAllowed: true })), {}, 'a key the screen does not hold is skipped');
});

test('Invoice Design sends shared keys only when they changed', () => {
  const out = save.dropUnchangedShared({ invoice_design: 'tally', stamp_url: 'data:s1', signature_url: '', sales_discount_enable: true },
    { stamp_url: 'data:s1', signature_url: null, sales_discount_enable: false }, ['stamp_url', 'signature_url', 'sales_discount_enable']);
  assert.deepEqual(plain(out), { invoice_design: 'tally', sales_discount_enable: true });
});

test('audit diff: only real changes, secrets hidden, IBAN partly hidden, long values shortened', () => {
  const before = { company_name: 'A', hi_sec_pin: '1111', einvoice_iban: 'AE070331234567890123456', invoice_print_opts: 'x'.repeat(500), phone: null, einvoice_enabled: false };
  const after = { company_name: 'B', hi_sec_pin: '2222', einvoice_iban: 'AE070331234567890129999', invoice_print_opts: 'y'.repeat(500), phone: '', einvoice_enabled: true };
  const c = audit.settingsChange(before, after, Object.keys(before));
  assert.deepEqual(plain(c.keys), ['company_name', 'einvoice_enabled', 'einvoice_iban', 'hi_sec_pin', 'invoice_print_opts']);
  assert.equal(c.oldData.hi_sec_pin, '(hidden)');
  assert.equal(c.newData.hi_sec_pin, '(hidden)');
  assert.match(c.newData.einvoice_iban, /9999$/);
  assert.ok(!String(c.newData.einvoice_iban).includes('0331234'));
  assert.match(c.newData.invoice_print_opts, /\(500 characters\)$/);
  assert.equal(c.newData.einvoice_enabled, true);
  assert.match(c.notes, /^Settings changed: company_name, einvoice_enabled/);
  assert.equal(audit.settingsChange({ a: 1 }, { a: '1' }, ['a']), null);
  assert.equal(audit.maskSettingValue('logo_url', 'data:image/png;base64,AAAA'), '(image, 26 characters)');
  assert.equal(audit.SECRET_SETTING_KEY.test('pincode'), false);
});

test('columns are read from the update pieces, updated_at ignored', () => {
  assert.deepEqual(plain(audit.settingsColumnsFromSets(['company_name = $1', 'invoice_decimals = $2', 'updated_at = now()'])), ['company_name', 'invoice_decimals']);
});

test('to_jsonb rows before and after an update give the audit diff (PGlite)', async () => {
  const db = new PGlite();
  await db.exec("create table settings (id text primary key, company_name text, einvoice_enabled boolean, vat_rate numeric, hi_sec_pin text); insert into settings values ('company','A',false,5,'9999')");
  const row = async () => (await db.query("select to_jsonb(s) as row from settings s where id = 'company'")).rows[0].row;
  const before = await row();
  await db.query("update settings set company_name = $1, einvoice_enabled = $2, vat_rate = $3 where id = 'company'", ['B', true, 5]);
  const c = audit.settingsChange(before, await row(), ['company_name', 'einvoice_enabled', 'vat_rate']);
  assert.deepEqual(plain(c.keys), ['company_name', 'einvoice_enabled']);
  assert.ok(!JSON.stringify(c).includes('9999'));
  await db.close();
});

test('saveSettings writes the audit row in the same transaction; Settings uses the changed-only payload', () => {
  const masters = read('src/lib/server/masters.ts');
  const tx = masters.slice(masters.indexOf('// Fix 678: read the written columns'), masters.indexOf('if (companyState)', masters.indexOf('// Fix 678: read the written columns')));
  assert.match(tx, /settingsChange\(beforeRow, await readRow\(\), auditCols\)/);
  assert.match(tx, /action: "SETTINGS_CHANGE"/);
  const page = read('src/routes/_authed/settings.tsx');
  assert.match(page, /settingsSavePayload\(keys, values/);
  assert.ok(!page.includes('const data = { ...form }'));
  assert.ok(!page.includes('admin / admin'));
  const design = read('src/routes/_authed/invoice-design.tsx');
  assert.match(design, /dropUnchangedShared\(\{/);
});
