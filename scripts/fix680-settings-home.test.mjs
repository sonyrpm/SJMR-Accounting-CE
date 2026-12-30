// Fix 680: Settings opens on a home page (setup checklist, all settings by group, recent settings changes from the audit
// log); the left nav is grouped; every old tab id still opens through #section / ?section= links.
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
const js = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/settings-navigation.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const nav = { exports: {} };
vm.runInNewContext(js, { module: nav, exports: nav.exports });
const { SETTINGS_SECTIONS, SETTINGS_GROUPS, settingsSectionForRoute, visibleSettingsSections } = nav.exports;

test('nav groups keep tab order and show each group once', () => {
  const g = view.groupSettingsSections([{ id: 'home', group: '' }, { id: 'a', group: 'X' }, { id: 'b', group: 'Y' }, { id: 'c', group: 'X' }]);
  assert.deepEqual(plain(g.map((x) => [x.group, x.items.map((i) => i.id)])), [['', ['home']], ['X', ['a', 'c']], ['Y', ['b']]]);
});

test('setup checklist: only real gaps, desktop folders only on desktop, e-invoicing rows only when on', () => {
  const full = { company_name: 'A', address: 'x', phone: '1', vat_trn: '100', logo_url: 'data:x', bank_details: 'b', backup_folder: 'C:/b', pdf_root_folder: 'C:/p' };
  assert.ok(view.setupChecklist(full, { desktop: true, noTax: false, canEinvoice: true }).every((r) => r.done));
  const empty = view.setupChecklist({}, { desktop: false, noTax: true, canEinvoice: true });
  assert.ok(!empty.some((r) => r.label === 'Tax registration number' || r.label === 'Backup folder'));
  const bank = view.setupChecklist({}, { desktop: true, noTax: false, canEinvoice: true }).find((r) => r.label === "Bank details for invoices");
  assert.equal(bank.section, "design");
  assert.equal(bank.anchor, "invoice-bank-details");
  const einv = view.setupChecklist({ einvoice_enabled: true }, { desktop: false, noTax: false, canEinvoice: true });
  assert.equal(einv.find((r) => r.label.startsWith('E-invoicing: trade')).section, 'einvoicing');
  assert.equal(view.setupChecklist({ einvoice_enabled: true }, { desktop: false, noTax: false, canEinvoice: false }).some((r) => r.label.startsWith('E-invoicing')), false);
});

test('legacy Settings sections and direct routes remain reachable within the shared workspace', () => {
  for (const id of ['company', 'tax', 'inventory', 'numbering', 'jobs', 'pdf', 'design', 'ui', 'system', 'currency']) {
    assert.ok(SETTINGS_SECTIONS.some((entry) => entry.id === id && !entry.path), id);
  }
  assert.deepEqual(plain(SETTINGS_GROUPS), ['Company', 'Sales & stock', 'Documents & print', 'People', 'PC & backup', 'My settings']);
  for (const [url, id] of Object.entries({ '/network': 'network', '/invoice-design': 'invoice-layout', '/shortcuts': 'shortcuts', '/users': 'users', '/backup': 'backup', '/companies': 'companies', '/cheque-templates': 'cheque-templates', '/dashboard-settings': 'dashboard-settings' })) {
    assert.equal(settingsSectionForRoute(url)?.id, id);
  }
  assert.equal(settingsSectionForRoute('/invoice-design', 'voucher')?.id, 'voucher');
  assert.equal(settingsSectionForRoute('/invoices'), undefined);
  assert.match(page, /const section: SectionId = named && !named\.path \? named\.id : "home"/);
  assert.match(page, /listAudit\(\{ data: \{ settingsSummary: true \} \}\)/);
  assert.match(page, /can\("logs", "view"\) \? \(/);
  assert.match(workspace, /data-settings-home/);
});

test('unified menu preserves company, licence, and role permissions', () => {
  const access = { canView: () => true, isEnabled: () => true, role: 'ADMIN', office: true, einvoicing: true };
  const ids = (override) => visibleSettingsSections({ ...access, ...override }).map(({ id }) => id);
  assert.ok(ids({}).includes('companies'));
  assert.ok(!ids({ office: false }).includes('companies'));
  assert.ok(!ids({ einvoicing: false }).includes('einvoicing'));
  const taxOnly = ids({ role: 'ACCOUNTANT', canView: (module) => module === 'taxSettings' });
  for (const id of ['einvoicing', 'tax', 'shortcuts', 'ui']) assert.ok(taxOnly.includes(id), id);
  for (const id of ['company', 'network', 'invoice-layout', 'modules']) assert.ok(!taxOnly.includes(id), id);
});
