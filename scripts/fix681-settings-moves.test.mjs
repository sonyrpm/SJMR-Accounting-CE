// Fix 681: options moved to where the work happens (purchase-bill lock and PDC days -> Sales & Purchases; RO and manufacturing
// -> RO & Manufacturing; invoice titles and bank details -> Invoice Designer > Document text) with pointers at the old place;
// Invoice Design asks before it switches on the company's place of supply.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
const root = path.resolve(import.meta.dirname, '..');
const loadTs = (file, needs = {}) => {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: () => needs });
  return mod.exports;
};
const save = loadTs('src/lib/settings-save.ts');
const view = loadTs('src/lib/settings-view.ts', loadTs('src/lib/nav-menu.ts'));
const page = fs.readFileSync(path.join(root, 'src/routes/_authed/settings.tsx'), 'utf8');
const design = fs.readFileSync(path.join(root, 'src/routes/_authed/invoice-design.tsx'), 'utf8');

test('the old places point to the new ones, and the new tabs save and search', () => {
  assert.match(page, /jump\("design"\)/);
  assert.match(page, /settingsSavePayload\(keys, values/);
  assert.match(fs.readFileSync(path.join(root, "src/lib/settings-navigation.ts"), "utf8"), /case "modules": return available\("settings"\) && admin/);
  const ids = (q) => view.matchSettingsSections([{ id: 'sales', label: 'Sales & purchases' }, { id: 'excel', label: 'Excel workbook' }, { id: 'design', label: 'Titles & bank details' }, { id: 'company', label: 'Company profile' }], q).map((s) => s.id);
  assert.deepEqual([...ids('pdc')], ['sales']);
  assert.deepEqual([...ids('bank details')], ['design']);
});

test('place of supply: asked only when the design turns it on', () => {
  assert.equal(save.placeOfSupplyNeedsAsk(true, true, false), true);
  assert.equal(save.placeOfSupplyNeedsAsk(true, true, true), false);
  assert.equal(save.placeOfSupplyNeedsAsk(false, true, false), false);
  assert.equal(save.placeOfSupplyNeedsAsk(true, false, false), false);
  assert.match(design, /\.\.\.\(turnsOnPlace && placeOk \? \{ place_of_supply: true \} : \{\}\)/);
  assert.match(design, /window\.confirm\("This design prints the place of supply/);
});

test('UAE provider and India portal settings have one home, apart from operational e-invoices', () => {
  const begin = page.indexOf('{section === "einvoicing" && canTaxView');
  const end = page.indexOf('{section === "sales"', begin);
  assert.ok(begin > 0 && end > begin);
  const einv = page.slice(begin, end);
  for (const key of ['gst_doc_extras', 'gst_einvoice_applicable', 'einvoice_enabled', 'trade_license_no', 'trade_license_type', 'trade_license_authority', 'einvoice_iban', 'einvoice_exempt_reason', 'einvoice_free_plan', 'einvoice_auto_lock', 'einvoice_receive_provider']) assert.ok(einv.includes(key), key);
  for (const component of ['GstPortalRows', 'EInvoiceProviderRows']) {
    assert.equal(page.split('<' + component).length - 1, 1, component);
    assert.ok(einv.includes('<' + component), component);
  }
  assert.match(einv, /fieldset disabled=\{!canTaxEdit\}/);
  assert.match(page, /canTaxEdit && \(section === "tax" \|\| section === "einvoicing" \|\| canSave\)/);
});
