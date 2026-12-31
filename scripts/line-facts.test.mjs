// under the item box of an invoice or bill line the stock and the last price are always readable, also in a narrow window;
// the customer card does not call a zero balance a credit. Real components and the real style rule in a real browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const rule = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8').match(/^\.line-facts \{[^}]+\}/m)[0];

test('stock and last price are never cut, and a zero balance is no credit', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-line-facts-'));
  let browser;
  try {
    const entry = path.join(dir, 'entry.tsx');
    fs.writeFileSync(entry, `import React from 'react';import{createRoot}from'react-dom/client';import{LineFacts,PartyRow}from'@/components/sale-facts';
const last={price:190.4762,priceIncl:200,date:'2026-11-28',unitFactor:1};window.__price=[];
const line=(item,o={})=><LineFacts item={item} short={0} party keepsGross onPrice={(...a)=>window.__price.push(a)} {...o}/>;
const F={overdue:0,overdueCount:0,oldestDays:0,limit:null};
const rows=[['stock',line({kind:'',stock:34,unit:'CAN',last})],['service',line({kind:'Service',stock:0,unit:'NOS',last})],['short',line({kind:'',stock:1234.5,unit:'CARTON',last:{...last,price:12345.67,priceIncl:12962.95}},{short:120})],['never',line({kind:'',stock:5,unit:'NOS',last:null})],['alone',line({kind:'',stock:5,unit:'NOS',last},{party:false})]];
createRoot(document.getElementById('app')).render(<main>{[210,330,700].map((w)=><table key={w} data-w={w} style={{tableLayout:'fixed',width:w}}><tbody>{rows.map(([id,el])=><tr key={id}><td data-id={id}>{el}</td></tr>)}</tbody></table>)}
{[-0.001,0,-12.5,40].map((b)=><p key={b} data-b={b}><PartyRow facts={{...F,balance:b}}/></p>)}</main>);`);
    const { rolldown } = await import('rolldown');
    const own = { '@/lib/server/sale-facts': 'export const saleFacts=async()=>({party:null,items:{}});', '@/lib/books-changed-client': 'export const useBooksChangedTick=()=>0;', '@/lib/use-app': 'export const useApp=()=>({settings:{}});' };
    const bundle = await rolldown({
      input: entry, platform: 'browser', cwd: root, logLevel: 'silent', resolve: { alias: { '@': path.join(root, 'src') } }, transform: { jsx: 'react-jsx', define: { 'process.env.NODE_ENV': '"test"' } },
      plugins: [{
        name: 'stubs',
        resolveId(s) { if (own[s]) return '\0own:' + s; if (['react', 'react/jsx-runtime', 'react-dom/client'].includes(s)) return require.resolve(s); },
        load: (id) => (id.startsWith('\0own:') ? own[id.slice(5)] : undefined),
      }],
    });
    const code = (await bundle.generate({ format: 'iife', codeSplitting: false })).output[0].code;
    await bundle.close();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(`<!doctype html><style>body{font-family:"Segoe UI",Arial,sans-serif}button{font:inherit;border:0;padding:0;background:none;text-align:left}td{padding:4px 6px}${rule}</style><div id="app"></div>`);
    await page.addScriptTag({ content: code });
    await page.locator('[data-line-facts]').first().waitFor();
    const seen = await page.locator('[data-w]').evaluateAll((all) => all.flatMap((t) => [...t.querySelectorAll('[data-line-facts]')].map((el) => {
      const range = document.createRange(); range.selectNodeContents(el);
      const text = range.getBoundingClientRect(), cell = el.parentElement.getBoundingClientRect();
      return { w: Number(t.dataset.w), id: el.parentElement.dataset.id, text: el.textContent, inside: text.left >= cell.left && text.right <= cell.right + 0.5 && el.scrollWidth <= el.clientWidth, lines: Math.round(el.getBoundingClientRect().height / 16), table: t.getBoundingClientRect().width };
    })));
    assert.equal(seen.length, 15);
    for (const s of seen) { assert.ok(s.inside, `${s.id} at ${s.w}: all of it is visible`); assert.equal(s.table, s.w, 'the text never widens the column'); }
    const at = (w, id) => seen.find((s) => s.w === w && s.id === id);
    assert.match(at(210, 'stock').text, /^Stock 34 CAN.*Last price 200\.00 incl\. on 28\/11\/2026$/);
    assert.match(at(210, 'service').text, /^Service.*Last price 200\.00/);
    assert.match(at(210, 'never').text, /Not sold to this customer before/);
    assert.equal(at(700, 'stock').lines, 1, 'one line when there is room');
    assert.ok(at(210, 'stock').lines >= 2, 'a second line in a narrow column');
    await page.locator('[data-w="210"] [data-id="stock"] button').click();
    assert.deepEqual(await page.evaluate(() => window.__price), [[200, true]], 'a click still puts the price on the line');
    const card = await page.locator('[data-b]').allInnerTexts();
    assert.match(card[0], /^Balance/); assert.match(card[1], /^Balance/); assert.match(card[2], /^In credit/); assert.match(card[3], /^Balance/);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
