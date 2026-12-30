import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { rolldown } from 'rolldown';
const root = path.resolve(import.meta.dirname, '..'), require = createRequire(import.meta.url);

// Fix 465: the shared search box (items, customers, vendors, accounts) keeps its text on click, never fills itself,
// and gives the old choice back when the user leaves without picking.
const harness = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SearchSelect } from ${JSON.stringify(path.join(root, 'src/components/search-select.tsx'))};
const items = [
  { id: 'i1', code: 'FT-0361', name: 'Hydraulic Pipe Changing - Ro machine' },
  { id: 'i2', code: 'FL-0108', name: 'FILTER YARN 20x4.5' },
  { id: 'i3', code: 'P777', name: 'Antiscalant 25 L' },
];
window.log = [];
function Line({ start, label, withUse = true, empty = false }) {
  const [line, setLine] = useState(start);
  window['line_' + label] = line;
  return React.createElement('div', { 'data-line': label },
    React.createElement(SearchSelect, {
      items, value: line.itemId || '', displayValue: line.description,
      emptyItems: empty ? [] : [items[1], items[0]], emptyNote: 'Items this customer bought before.',
      placeholder: 'Search item ' + label, getCode: (i) => i.code, getLabel: (i) => i.name, getCreateName: (i) => i.name,
      createLabel: 'Add new item', onCreate: (n) => window.log.push(['create', n]),
      extraCreate: { label: 'Add as service item', onCreate: (n) => window.log.push(['service', n]) },
      onChange: (id, it) => setLine((p) => it ? { itemId: id, description: it.name } : { ...p, itemId: null }),
      onQueryCommit: (q) => setLine({ itemId: null, description: q }),
      onUseText: withUse ? (q) => setLine((p) => ({ ...p, description: q })) : undefined,
      onEnterAdvance: () => document.getElementById('qty-' + label).focus(),
    }),
    React.createElement('input', { id: 'qty-' + label, 'aria-label': 'qty ' + label }));
}
createRoot(document.getElementById('app')).render(React.createElement('div', null,
  React.createElement(Line, { label: 'A', start: { itemId: 'i1', description: 'Hydraulic Pipe Changing - Ro machine' } }),
  React.createElement(Line, { label: 'B', start: { itemId: null, description: '' } }),
  React.createElement('button', { id: 'away' }, 'away')));
`;

test('Fix 465: search box keeps the name, never fills itself, restores on leave, offers add / use-text', { skip: BROWSER_SKIP }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix465-'));
  let browser;
  try {
    const entry = path.join(dir, 'entry.tsx');
    fs.writeFileSync(entry, harness);
    const mocks = {
      '@/components/ui': `import React from 'react';export const Input=React.forwardRef((p,r)=>React.createElement('input',{...p,ref:r}));`,
      '@/lib/shortcuts': `export const focusNextControl=(el)=>{const all=[...document.querySelectorAll('input,button')];const i=all.indexOf(el);all[i+1]?.focus();};`,
      '@/lib/party-contact': `export const searchPartyHint=()=>null;`,
    };
    const bundle = await rolldown({ input: entry, platform: 'browser', cwd: root, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } }, plugins: [{ name: 'fx', resolveId(s) { if (s in mocks) return '\0fx:' + s; if (['react', 'react-dom/client', 'react-dom', 'react/jsx-runtime'].includes(s)) return require.resolve(s); }, load(id) { if (id.startsWith('\0fx:')) return mocks[id.slice(4)]; } }] });
    const out = await bundle.generate({ format: 'iife' }); await bundle.close();
    browser = await chromium.launch({ headless: true });
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } }), errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setContent('<div id="app"></div>'); await page.addScriptTag({ content: out.output[0].code });
      const a = page.getByPlaceholder('Search item A'), b = page.getByPlaceholder('Search item B');
      const lineA = () => page.evaluate(() => window.line_A), lineB = () => page.evaluate(() => window.line_B);

      // 1. Click on a line with an item: the name stays and is selected (copy / replace by typing), current choice marked first.
      await a.click();
      assert.equal(await a.inputValue(), 'Hydraulic Pipe Changing - Ro machine', 'name kept on click');
      assert.equal(await a.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), 'Hydraulic Pipe Changing - Ro machine', 'whole name selected');
      const first = page.locator('[data-search-menu] [role=option]').first();
      assert.match(await first.innerText(), /Hydraulic Pipe Changing/);
      assert.equal(await first.getAttribute('data-current'), '', 'current item marked first');
      assert.equal(await page.locator('[data-search-menu] [aria-selected=true]').count(), 0, 'nothing pre-highlighted');

      // 2. Enter without typing or choosing keeps the item and moves on.
      await a.press('Enter'); await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'qty-A');
      assert.equal((await lineA()).itemId, 'i1');

      // 3. Change the text, then leave without picking: the item comes back unchanged.
      await a.click(); await a.press('End'); await a.type(' extra');
      assert.equal(await a.inputValue(), 'Hydraulic Pipe Changing - Ro machine extra', 'click + End + type edits the name');
      await page.locator('[data-search-menu] [data-use-text]').waitFor();
      assert.match(await page.locator('[data-search-menu] [data-create]').innerText(), /Add new item “Hydraulic Pipe Changing - Ro machine extra”/);
      assert.match(await page.locator('[data-search-menu] [data-extra-create]').innerText(), /Add as service item/);
      assert.match(await page.locator('[data-search-menu] [data-use-text]').innerText(), /on this line only \(keeps Hydraulic/);
      await page.locator('#away').click(); await page.waitForTimeout(300);
      assert.deepEqual(await lineA(), { itemId: 'i1', description: 'Hydraulic Pipe Changing - Ro machine' }, 'restored after leaving');
      assert.equal(await a.inputValue(), 'Hydraulic Pipe Changing - Ro machine');

      // 4. Esc gives the original back too.
      await a.click(); await a.type('zzz'); await a.press('Escape');
      assert.equal(await a.inputValue(), 'Hydraulic Pipe Changing - Ro machine');
      assert.equal((await lineA()).itemId, 'i1');

      // 5. "Use on this line only" keeps the item and changes only the line text.
      await page.locator('#away').click(); await page.waitForTimeout(250);
      await a.click(); await a.type('Pipe change, RO unit 2');
      await page.locator('[data-search-menu] [data-use-text]').click();
      assert.deepEqual(await lineA(), { itemId: 'i1', description: 'Pipe change, RO unit 2' });
      await page.locator('#away').click(); await page.waitForTimeout(300);
      assert.equal(await a.inputValue(), 'Pipe change, RO unit 2');

      // 6. Add new item / Add as service item hand the typed name over.
      await page.locator('#away').click(); await page.waitForTimeout(250);
      await a.click(); await a.type('RO Pump Service');
      await page.locator('[data-search-menu] [data-extra-create]').click();
      assert.deepEqual(await page.evaluate(() => window.log.at(-1)), ['service', 'RO Pump Service']);
      assert.equal((await lineA()).itemId, 'i1', 'opening Add does not drop the line item');

      // 7. Empty line: Enter / Tab without choosing fills NOTHING (old bug: the first row was taken).
      await b.click();
      assert.equal(await b.inputValue(), '');
      await b.press('Enter');
      assert.deepEqual(await lineB(), { itemId: null, description: '' }, 'Enter on an empty box fills nothing');
      await b.press('Tab'); await page.waitForTimeout(300);
      assert.deepEqual(await lineB(), { itemId: null, description: '' }, 'Tab on an empty box fills nothing');

      // 8. Arrow down then Enter = picks on purpose; typing then Enter = picks the match.
      await b.click(); await b.press('ArrowDown'); await b.press('Enter'); await page.waitForTimeout(80);
      assert.equal((await lineB()).itemId, 'i2', 'arrow + Enter picks the first row');
      await b.click(); await b.type('antis'); await b.press('Enter');
      assert.equal((await lineB()).itemId, 'i3', 'typed match picked');

      // 9. Clearing the text and leaving removes the choice (deliberate).
      await b.click(); await b.press('Control+A'); await b.press('Backspace');
      await page.locator('#away').click(); await page.waitForTimeout(300);
      assert.equal((await lineB()).itemId, null, 'emptied box clears the choice');

      // 10. A typed name on an empty line is kept as typed text (unchanged behaviour).
      await b.click(); await b.type('Labour charges'); await page.locator('#away').click(); await page.waitForTimeout(300);
      assert.deepEqual(await lineB(), { itemId: null, description: 'Labour charges' });

      // 11. Fix 467: the list offers the typed name as plain text, even when it matches an item.
      await b.click(); await b.press('Control+A'); await b.press('Backspace'); await b.type('Antiscalant');
      await page.locator('[data-search-menu] [data-type-text]').click();
      assert.deepEqual(await lineB(), { itemId: null, description: 'Antiscalant' });

      // 12. Fix 467: over a chosen item, "Text only" drops the item and keeps the typed text.
      await b.click(); await b.press('ArrowDown'); await b.press('Enter'); await page.waitForTimeout(80);
      assert.equal((await lineB()).itemId, 'i2');
      await b.click(); await b.type('Site visit');
      assert.match(await page.locator('[data-search-menu] [data-type-text]').innerText(), /Text only “Site visit” \(no item\)/);
      await page.locator('[data-search-menu] [data-type-text]').click();
      assert.deepEqual(await lineB(), { itemId: null, description: 'Site visit' });

      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
