import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const code = ts.transpileModule(fs.readFileSync(new URL('../src/lib/vat201-pack.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const mod = { exports: {} };
const escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const moneyModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL('../src/lib/money.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { module: moneyModule, exports: moneyModule.exports });
const printCss = fs.readFileSync(new URL('../src/lib/report-export.ts', import.meta.url), 'utf8').match(/REPORT_PRINT_CSS = `([\s\S]*?)`;/)[1];
const deps = { '@/lib/money': moneyModule.exports, '@/lib/amount-format': { formatAmount: value => new Intl.NumberFormat('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value) }, '@/lib/report-export': { REPORT_PRINT_CSS: printCss }, '@/lib/utils': { formatDate: String, formatCurrency: value => 'AED ' + value.toFixed(2) }, '@/lib/statement-layout': { escapeHtml }, '@/lib/report-design': { activeReportDesign: () => ({ look: { accent: '#365c6b', font: 'noto', sizePt: 9.5 }, page: { paper: 'A4', marginTopMm: 12, marginSideMm: 12, marginBottomMm: 12 }, header: { printedOn: true, printedBy: true }, footer: { text: '{company} · {report}', pages: 'x-of-y' } }), expandFooter: (t, v) => t.replace('{company}', v.company).replace('{report}', v.report), fontStack: () => 'Arial, sans-serif', reportUser: () => 'Ahmed' }, '@/lib/vat201': { vat201CellText: c => c.kind === 'amount' ? c.value.toFixed(2) : c.kind === 'blank' ? '---' : 'Not available / requires review' } };
vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => { assert.ok(name in deps, name); return deps[name]; } });
const cell = value => ({ kind: 'amount', value });
function fixture(count = 1) {
  const source = { id: 'inv1', docNo: 'INV-001', date: '2026-10-01', party: 'Example & Co', kind: 'invoice', vatKind: 'STANDARD', taxable: 100, vat: 5, placeName: 'Ajman', box: '1d', reason: 'classified' };
  return { status: 'Draft / Review Required', basis: 'Posted transaction basis', rangeLabel: 'Custom range', from: '2026-10-01', to: '2026-10-22', company: { company_name: 'Test company', address: 'Test address', vat_trn: 'TEST' }, boxes: [{ box: '1d', label: 'Standard rated supplies in Ajman', amount: cell(100), vat: cell(5), adjustment: cell(0), sources: Array.from({ length: count }, (_, i) => ({ ...source, id: `i${i}`, docNo: `INV-${String(i + 1).padStart(3, '0')}` })) }, { box: '9', label: 'Standard rated expenses', amount: cell(40), vat: cell(2), adjustment: cell(0), sources: [{ ...source, kind: 'purchase', id: 'p1', docNo: 'BILL-001', party: 'Vendor', taxable: 40, vat: 2, box: '9' }] }], review: [], outputAmount: 100, inputAmount: 40, a1: 5, a2: 0, a3: 2, a4: 0, a5: 5, a6: 2, a7: 3 };
}
test('VAT 201 HTML includes sales and purchase detail tables with the approved columns and inclusive totals', () => {
 const data = fixture(); const before = JSON.stringify(data); const pack = mod.exports.vat201Pack(data, 'October');
 assert.match(pack.html, /Box 1d/); assert.match(pack.html, /INV-001/); assert.match(pack.html, /BILL-001/);
 for (const section of pack.html.matchAll(/<section class="vat201-detail"[\s\S]*?<\/section>/g)) {
  for (const header of ['Date', 'Document', 'Taxable', 'VAT', 'Total incl. VAT']) assert.ok(section[0].includes(header));
  assert.doesNotMatch(section[0], /Category|Emirate|Adjustment/);
 }
 assert.match(pack.html, /<th>Customer<\/th>/); assert.match(pack.html, /<th>Supplier<\/th>/);
 assert.equal(pack.sheets.find(s => s.name === 'Box 1d details').rows[0][5], 105);
 assert.equal(pack.sheets.find(s => s.name === 'Box 9 details').rows.at(-1)[5], 42);
 for (const box of ['Box 8', 'Box 11', 'Box 12', 'Box 13', 'Box 14']) assert.ok(pack.html.includes(box), box);
 assert.match(pack.html, /Posted transaction basis/); assert.equal(JSON.stringify(data), before, 'export never changes source transactions');
});
test('every source row is exported without the screen pagination or a row limit', () => {
 const pack = mod.exports.vat201Pack(fixture(230), 'October');
 assert.match(pack.html, /INV-230/);
 const detail = pack.sheets.find(s => s.name === 'Box 1d details'); assert.ok(detail); assert.equal(detail.rows.length, 231); assert.equal(detail.rows[229][1], 'INV-230');
 assert.ok(pack.sheets.find(s => s.name === 'Box 9 details').rows.some(r => r.includes('BILL-001')));
 assert.match(pack.html, /table-header-group/); assert.match(pack.html, /break-inside: avoid/);
});
test('source fields remain escaped and review rows remain available in HTML and Excel', () => {
 const data = fixture(); data.boxes[0].sources[0].party = '<img src=x onerror=alert(1)>'; data.boxes[0].label = '<script>bad</script>';
 data.review = [{ ...data.boxes[0].sources[0], docNo: 'REVIEW-01', reason: '<b>Missing classification</b>' }];
 const pack = mod.exports.vat201Pack(data, 'October');
 assert.doesNotMatch(pack.html, /<img|<script>|<b>Missing/); assert.match(pack.html, /&lt;img/); assert.match(pack.html, /REVIEW-01/);
 assert.equal(pack.sheets.find(s => s.name === 'Review').rows[0][1], 'REVIEW-01');
});


test('signed credit/debit values and stored VAT are preserved in inclusive totals', () => {
 const data = fixture();
 data.boxes[0].sources = [
  { ...data.boxes[0].sources[0], taxable: 10.01, vat: 0.50 },
  { ...data.boxes[0].sources[0], kind: 'credit-note', id: 'credit', docNo: 'CN-001', taxable: -1.01, vat: -0.05 },
 ];
 const before = JSON.stringify(data);
 const pack = mod.exports.vat201Pack(data, 'October');
 const sheet = pack.sheets.find(s => s.name === 'Box 1d details');
 assert.deepEqual(Array.from(sheet.rows[0].slice(3)), [10.01, 0.5, 10.51]);
 assert.deepEqual(Array.from(sheet.rows[1].slice(3)), [-1.01, -0.05, -1.06]);
 assert.deepEqual(Array.from(sheet.rows[2].slice(3)), [9, 0.45, 9.45]);
 assert.equal(JSON.stringify(data), before);
 assert.match(pack.html, /-1.06/);
});

test('full print document keeps summary first, unavailable statuses and review after the schedules', () => {
 const data = fixture();
 data.boxes.push({ box: '6', label: 'Goods imported into the UAE', amount: { kind: 'unavailable' }, vat: { kind: 'unavailable' }, adjustment: { kind: 'unavailable' }, sources: [] });
 data.review = [{ ...data.boxes[0].sources[0], docNo: 'REVIEW-02', reason: 'Missing classification' }];
 const pack = mod.exports.vat201Pack(data, 'October', { phone: '<img src=x onerror=alert(1)>', email: 'x&y@example.test' });
 assert.ok(pack.fullHtml.startsWith('<!DOCTYPE html>'));
 assert.equal(pack.article, pack.html);
 assert.match(pack.fullHtml, /Not available \/ requires review/);
 assert.match(pack.fullHtml, /Adjustment/);
 assert.doesNotMatch(pack.fullHtml, /<img|<script|<svg/i);
 assert.match(pack.fullHtml, /x&amp;y@example.test/);
 assert.ok(pack.html.indexOf('class="vat201-summary"') < pack.html.indexOf('data-box="1d"'));
 assert.ok(pack.html.indexOf('data-box="1d"') < pack.html.indexOf('data-box="9"'));
 assert.ok(pack.html.indexOf('data-box="9"') < pack.html.indexOf('class="vat201-review"'));
 assert.match(pack.html, /break-before: page/);
});

test('an empty period prints the summary without empty schedule pages or omitted review data', () => {
 const data = fixture();
 data.boxes.forEach(row => { row.sources = []; });
 const pack = mod.exports.vat201Pack(data, 'October');
 assert.doesNotMatch(pack.html, /<section class="vat201-detail"/);
 assert.equal(pack.sheets.filter(sheet => / details$/.test(sheet.name)).length, 0);
 assert.match(pack.html, /VAT return summary/);
});
