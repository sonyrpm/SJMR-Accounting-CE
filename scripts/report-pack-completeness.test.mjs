import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const utils = { formatDate: String, formatCurrency: n => Number(n).toFixed(2) };
function moduleAt(file, deps = {}, globals = {}) {
 const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
 const mod = { exports: {} }; vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => { assert.ok(name in deps, name); return deps[name]; }, ...globals }); return mod.exports;
}
const html = moduleAt('src/lib/report-html.ts', { '@/lib/utils': utils, '@/lib/statement-layout': { escapeHtml: esc } });
const trial = moduleAt('src/lib/trial-balance.ts', { '@/lib/money': { money: n => Math.round(n * 100) / 100, moneyHalfUnit: () => 0.005 } });
const columns = moduleAt('src/lib/statement-columns.ts');
const design = moduleAt('src/lib/report-design.ts', { './amount-format.ts': { amountLocale: () => 'en-US' }, './statement-columns.ts': columns });
// Fix 743: a small stand-in for the report platform that prints every cell value, so these tests check which rows and columns reach print and Excel
const cells = (cols, row) => cols.map(c => esc(row[c.key] ?? '')).join(' | ');
const platformDoc = doc => `<article>${esc(doc.title)} ${esc(doc.period ?? '')} ${esc(doc.basis ?? '')} ${(doc.notes ?? []).map(esc).join(' ')} ${doc.rows.map(r => cells(doc.columns, r)).join('\n')} ${doc.totals ? cells(doc.columns, doc.totals) : ''} ${(doc.sections ?? []).map(sec => esc(sec.title) + sec.rows.map(r => cells(sec.columns, r)).join('\n') + (sec.totals ? cells(sec.columns, sec.totals) : '')).join('\n')}</article>`;
const platform = { platformArticleHtml: platformDoc, platformDocumentHtml: platformDoc };
const tables = moduleAt('src/lib/report-tables.ts', { '@/lib/report-design': design, '@/lib/report-platform': platform });
const gst = moduleAt('src/lib/gst-report-pack.ts', { '@/lib/utils': utils, '@/lib/report-tables': tables });
function reportFunctions() {
 const source = fs.readFileSync(path.join(root, 'src/routes/_authed/reports.tsx'), 'utf8');
 const ast = ts.createSourceFile('reports.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
 const names = ['buildPack', 'jobPack', 'stmtPack', 'periodMove', 'cellValue', 'purchaseBillTypeLabel'];
 const selected = ast.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text)).map(n => 'export ' + n.getText(ast)).join('\n');
 const code = ts.transpileModule(selected, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
 const mod = { exports: {} };
 vm.runInNewContext(code, { module: mod, exports: mod.exports, ...html, ...utils, ...gst, ...trial, ...tables, activeReportDesign: design.activeReportDesign, REPORT_SETS: design.REPORT_SETS, money: n => Math.round(n * 100) / 100, taxIdWord: () => 'TRN', vatWord: () => 'VAT', reportDocumentHtml: doc => JSON.stringify(doc), reportArticleHtml: doc => JSON.stringify(doc), escapeHtml: esc, buildBalanceSheet: () => ({title:'Balance sheet',periodLabel:'October',currencyLabel:'AED',file:'bs.xlsx',excel:[['A','Total',100]],article:'<article>Main totals</article>',html:'<html><article>Main totals</article></html>'}), linedReportHtml: doc => ({article: JSON.stringify(doc),html:JSON.stringify(doc)}), statementDocumentHtml: doc => JSON.stringify(doc), storedStatementChoice: () => null, statementColumnsFor: () => ['date','type','no','debit','credit','balance'].map(id => ({ id, label: id, numeric: ['debit','credit','balance'].includes(id), fmt: 'text', align: 'left' })), statementDocument: doc => doc, statementColumnNumeric: id => ['debit','credit','balance'].includes(id), statementColumnLabel: String });
 return mod.exports;
}
const packs = reportFunctions();
test('sales and purchase report exports include the last transaction and all report rows', () => {
 for (const tab of ['sales', 'purchases']) {
  const rows = Array.from({ length: 230 }, (_, i) => ({ date: '2026-10-01', no: `DOC-${i}`, customer: 'Customer', supplier: 'Supplier', code: 'P1', trn: '', subtotal: 10, vat: 0.5, total: 10.5, paid: 0, balance: 10.5 }));
  const payload = { from: '2026-10-01', to: '2026-10-22', invoices: rows, bills: rows, totals: { count: 230, taxable: 2300, vat: 115, sales: 2415, purchases: 2415, paid: 0, outstanding: 2415 } };
  const pack = packs.buildPack(tab, { [tab]: payload, period: 'Unapplied November filter', company: {}, currency: 'AED' });
  assert.match(pack.title, /2026-10-01 – 2026-10-22/);
  assert.equal(pack.sheets[0].subtitle, '2026-10-01 – 2026-10-22');
  assert.match(pack.html, /DOC-229/); assert.equal(pack.sheets[0].rows.length, 231);
 }
});
test('purchase exports identify the selected bill type and show its rows and totals', () => {
 for (const [billType, label] of [['all', 'All purchase bills'], ['petty-cash', 'Petty cash purchase bills'], ['normal', 'Normal purchase bills']]) {
  const bills = [{ date: '2026-10-01', no: 'PB-807', supplier: 'Vendor', subtotal: 100, vat: 5, total: 105, paid: 105, balance: 0 }];
  const purchases = { billType, from: '2026-10-01', to: '2026-10-31', bills,
    totals: { count: 1, taxable: 100, vat: 5, purchases: 105, paid: 105, outstanding: 0 } };
  const pack = packs.buildPack('purchases', { purchases, company: {}, currency: 'AED' });
  assert.ok(pack.fullHtml.includes(label));
  assert.match(pack.fullHtml, /PB-807/);
  assert.ok(pack.sheets[0].title.includes(label));
  assert.equal(pack.sheets[0].rows.length, 2);
  if (billType !== 'all') assert.ok(pack.file.includes(billType));
 }
});
test('legacy VAT detail exports include debit notes as well as invoices, credit notes and purchases', () => {
 const doc = no => ({ date: '2026-10-01', no, party: 'Party', trn: '', taxable: 10, vat: 0.5, total: 10.5 });
 const data = { from: '2026-10-01', to: '2026-10-22', boxes: new Proxy({}, { get: () => 0 }), sales: [doc('SALE')], creditNotes: [doc('CREDIT')], purchases: [doc('BUY')], debitNotes: [doc('DEBIT-TAIL')] };
 const pack = packs.buildPack('vat', { vat: data, period: 'October', company: {}, currency: 'AED' });
 for (const marker of ['SALE', 'CREDIT', 'BUY', 'DEBIT-TAIL']) assert.ok(pack.html.includes(marker), marker);
 assert.ok(pack.sheets.some(s => s.name === 'Debit notes' && s.rows.some(r => r.includes('DEBIT-TAIL'))));
});
test('all eight GST exports keep every displayed row, total, warning and explanatory note', () => {
 const table = { headers: ['Document', 'Taxable'], rows: Array.from({ length: 230 }, (_, i) => [`GST-${i}`, i]), total: ['Total', 26335] };
 const reports = Object.fromEntries(['salesRegister', 'purchaseRegister', 'rateSummary', 'hsnSummary', 'gstr1Summary', 'gstr3bSummary', 'liability', 'itc'].map(k => [k, table]));
 const data = { blocked: false, company: { name: 'GST Company', gstin: 'TEST' }, from: '2026-10-01', to: '2026-10-22', warnings: ['Review <unverified> evidence'], reports };
 for (const tab of gst.GST_REPORT_TABS) {
  const pack = gst.gstPack(tab, data, 'October'); assert.match(pack.html, /GST-229/); assert.equal(pack.sheets[0].rows.length, 231); assert.match(pack.html, /Review &lt;unverified&gt; evidence/);
  assert.ok(pack.sheets.some(s => s.name === 'Warnings')); if (pack.note) assert.ok(pack.html.includes(esc(pack.note)));
 }
 assert.equal(gst.gstPack('gst-sales', { blocked: true }, ''), null);
});
test('all nine Job Work packs include section detail rows and section totals in Excel and PDF', () => {
 for (const report of ['job-summary','job-ledger','job-profit','job-billing','job-invoices','job-cost','job-wip','job-hours','job-exceptions']) {
  // Fix 745: the main table follows the report's column set; the columns of an extra table come from the report
  const set = design.REPORT_SETS[report].columns; const text = set.find(c => !c.numeric).id; const money = set.find(c => c.numeric).id;
  const cols = [{ key: text, label: 'Document' }, { key: money, label: 'Amount', numeric: true }];
  const rows = Array.from({ length: 230 }, (_, i) => ({ [text]: `JOB-${i}`, [money]: i }));
  const sec = [{ key: 'no', label: 'Document' }, { key: 'amount', label: 'Amount', numeric: true }];
  const secRows = Array.from({ length: 230 }, (_, i) => ({ no: `JOB-${i}`, amount: i }));
  const data = { report, title: 'Job report', basis: 'Posted', currency: 'AED', company: {}, filters: '', notes: ['Read note'], columns: cols, rows, totals: { [text]: 'Main total', [money]: 26335 }, sections: [{ title: 'Supporting details', note: 'Section note', columns: sec, rows: secRows, totals: { no: 'Section total', amount: 26335 } }] };
  const pack = packs.jobPack(data, {}); assert.equal(pack.sheets[0].rows.length, 231); assert.equal(pack.sheets[1].rows.length, 231); assert.equal(pack.sheets[1].rows.at(-1)[0], 'Section total'); assert.match(pack.fullHtml, /JOB-229/); assert.match(pack.fullHtml, /Section total/); assert.equal(pack.sheets[0].rows.at(-1)[0] === 'Main total' || pack.sheets[0].rows.at(-1).includes('Main total'), true);
 }
});
test('all five payroll view exports include the complete selected dataset', () => {
 const rows = Array.from({ length: 230 }, (_, i) => ({ employee: `EMP-${i}`, code: `E-${i}`, runNo: `RUN-${i}`, paymentNo: `PAY-${i}`, date: '2026-10-01', from: '2026-10-01', to: '2026-10-22', basic: 10, allowances: 2, deductions: 1, gross: 12, net: 11, account: 'Bank', method: 'Bank', description: `Deduction-${i}`, amount: 1, name: `Account-${i}`, debit: 12, credit: 12 }));
 const pay = { from: '2026-10-01', to: '2026-10-22', summary: rows, salary: rows, payments: rows, deductions: rows, accounts: rows };
 for (const payView of ['summary','salary','payments','deductions','accounts']) { const pack = packs.buildPack('payroll', { pay, payView, period: 'October', company: {}, currency: 'AED' }); assert.equal(pack.sheets[0].rows.length, 230); assert.ok(pack.html.includes(payView === 'accounts' ? 'Account-229' : 'EMP-229')); }
});
const due = moduleAt('src/lib/due-report-pack.ts', { '@/lib/report-tables': tables });
test('both due reports keep all documents, party totals, grand total and warning notes in print and Excel', () => {
 const rows = Array.from({ length: 230 }, (_, i) => ({ number: `DUE-${i}`, date: '2026-10-01', dueDate: i === 0 ? '2026-10-15' : null, total: 10, paid: 1, credit: 2, outstanding: 7, status: 'Partially Paid' }));
 const group = { partyName: 'Customer <name>', partyCode: 'P1', count: 230, total: 2300, paid: 230, credit: 460, outstanding: 1610, rows };
 const data = { basis: 'Current outstanding', discrepancyCount: 2, unknownDueCount: 229, groups: [group], partyCount: 1, documentCount: 230, outstanding: 1610 };
 for (const side of ['sales', 'purchases']) { const pack = due.dueReportPack(data, side, 'AED'); assert.match(pack.html, /DUE-229/); assert.match(pack.html, /Customer &lt;name&gt;/); assert.match(pack.html, /over-settled/); assert.match(pack.html, /2026-10-15/); assert.equal(pack.sheets[0].rows.length, 232); assert.equal(pack.sheets[0].rows.at(-1)[8], 1610); assert.equal(pack.sheets[0].rows[0][4], '2026-10-15'); assert.equal(pack.sheets[1].rows.length, 3); }
});
test('year-end output includes the trial balance and audit output labels the existing row limit', () => {
 const year = fs.readFileSync(path.join(root, 'src/routes/_authed/year-end.tsx'), 'utf8'); assert.match(year, /<h2>Trial balance<\/h2>/); assert.match(year, /preview\.balances\.map\(a =>/);
 const audit = fs.readFileSync(path.join(root, 'src/routes/_authed/logs.tsx'), 'utf8'); assert.match(audit, /basis: \["All activity[^\]]*limitNote\]/); assert.match(audit, /subtitle: `\$\{period\}\$\{limitNote/);
 const cash = fs.readFileSync(path.join(root, 'src/routes/_authed/cash-assets/$kind.tsx'), 'utf8'); assert.match(cash, /reportDocumentHtml\(doc\)/);
});
test('balance sheet exports include both current-party schedules with the same historical-balance warning as the screen', () => {
 const parties = Array.from({ length: 230 }, (_, i) => ({ code: `P-${i}`, name: `Party-${i}`, balance: i }));
 const pack = packs.buildPack('bs', { fin: { debtors: parties, creditors: parties }, statementMode: 'detailed', currency: 'AED', company: {} });
 assert.equal(pack.sheets.length, 3); assert.equal(pack.sheets[1].rows.length, 230); assert.equal(pack.sheets[2].rows.length, 230);
 assert.match(pack.fullHtml, /Party-229/); assert.match(pack.fullHtml, /not restated to the balance-sheet date/); assert.match(pack.fullHtml, /not part of the statement totals/);
 assert.equal(pack.sheets[0].rows[0][2], 100, 'supporting schedules do not change statement totals');
});
test('customer, supplier and account statements keep every movement and opening and closing balances', () => {
 const lines = Array.from({ length: 230 }, (_, i) => ({ date: '2026-10-01', no: `MOVE-${i}`, kind: 'Journal', source: 'Journal', narration: 'Line', debit: 1, credit: 0, balance: i + 1 }));
 for (const tab of ['cust','supp','ledger']) {
  const payload = { customer: { code: 'C1', name: 'Customer' }, supplier: { code: 'S1', name: 'Supplier' }, account: { code: 'A1', name: 'Bank' }, lines, from: '2026-10-01', to: '2026-10-22', opening: 0, closing: 230, accountingBasis: 'Actual', provisionalAdjustment: 0 };
  const pack = packs.buildPack(tab, { custStmt: payload, suppStmt: payload, ledger: payload, currency: 'AED', company: {} });
  assert.match(pack.fullHtml, /MOVE-229/); assert.equal(pack.sheets[0].rows.length, 232); assert.equal(pack.sheets[0].rows.at(-1).at(-1), 230);
 }
});
test('all fourteen inventory report panels export every displayed row and column', () => {
 let printed, exported;
 const stockPack = moduleAt('src/lib/stock-report-pack.ts', { '@/lib/report-tables': tables });
 const kindOf = { 'stk-summary':'summary','stk-valuation':'valuation','stk-ledger':'ledger','stk-layers':'layers','stk-avg':'average','stk-profit':'profit','stk-moves':'moves','stk-age':'age','stk-low':'low','stk-gl':'reconcile','stk-adj':'adjustments','stk-consume':'adjustments','stk-free':'adjustments','stk-value':'adjustments' };
 let data;
 const api = moduleAt('src/components/stock-report-panel.tsx', { '@/components/list-column-resize': { ResizableListTable: 'table' }, '@/components/data-list': { LongRows: 'tbody' }, 'react/jsx-runtime': jsx, react: { useState: (init) => [typeof init === 'function' ? init() : init, () => {}], useEffect: () => {}, useRef: (init) => ({ current: init }) }, '@tanstack/react-query': { useQuery: options => options.queryKey[0] === 'stock-items' ? { data: [] } : { data } }, '@/lib/server/stock-reports': {}, '@/lib/server/inventory-adjust': {}, '@/lib/server/masters': {}, '@/components/ui': { Alert: 'alert', Button: 'button', Field: 'label' }, '@/components/search-select': { SearchSelect: 'select' }, '@/lib/report-export': { printHtml: (title, html) => { printed = html; }, downloadExcel: async (name, sheets) => { exported = sheets; } }, '@/lib/use-app': { useApp: () => ({ settings: { company_name: 'Test', currency: 'AED' } }) }, '@/lib/stock-report-pack': stockPack });
 const nodes = v => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === 'object' ? [v,...nodes(v.props?.children)] : [];
 for (const [kind, report] of Object.entries(kindOf)) {
  // 730 rows: the screen draws 300 at a time (Fix 925), Print and Excel hold every row
  // one report row per stock row, written in the layout of that report (text columns first get the markers)
  const cols = design.REPORT_SETS[`stock-${report}`].columns;
  const rows = Array.from({ length: 730 }, (_, i) => { let t = 0; return cols.map(c => c.fmt === 'date' ? '2026-10-01' : c.numeric ? String(i) : (t++ === 0 ? `STOCK-${i}` : `Item <${i}>`)); });
  data = { kind: 'Stock report', headers: cols.map(c => c.label), rows, count: rows.length, note: 'Current valuation' };
  const tree = api.StockReportPanel({ kind, from:'2026-10-01', to:'2026-10-22', itemId:'', onItem(){}, company:'Test' });
  nodes(tree).find(x => x.type === 'button' && x.props.children === 'Print / PDF').props.onClick();
  nodes(tree).find(x => x.type === 'button' && x.props.children === 'Excel').props.onClick();
  assert.match(printed, /STOCK-729/, kind); assert.match(printed, /Item &lt;729&gt;|STOCK-729/, kind); assert.equal(exported[0].rows.length, 730, kind); assert.equal(exported[0].headers.length, cols.length, kind);
 }
});
test('invoice and receipt histories include all filtered rows and the active total', () => {
 const source = fs.readFileSync(path.join(root,'src/components/customer-history.tsx'),'utf8'); const ast = ts.createSourceFile('history.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const helpers = ast.statements.filter(n => ts.isFunctionDeclaration(n) && ['companyOf'].includes(n.name?.text)).map(n => n.getText(ast)).join('\n');
 const bodies=[]; function walk(n) { if (ts.isFunctionDeclaration(n) && n.name?.text === 'reportBody') bodies.push(n.getText(ast)); ts.forEachChild(n,walk); } walk(ast); assert.equal(bodies.length,2);
 const rows = Array.from({length:230},(_,i)=>({invoiceNo:`HIST-${i}`,receiptNo:`HIST-${i}`,invoiceDate:'2026-10-01',receiptDate:'2026-10-01',customerName:'Customer',totalAmount:10,paidAmount:2,balance:8,amount:10,paymentMethod:'Bank',cashAccount:'Bank',reference:'Ref',inactive:false,status:'Active'}));
 for (const body of bodies) { const code=ts.transpileModule(helpers+'\nexport '+body,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText; const mod={exports:{}}; vm.runInNewContext(code,{module:mod,exports:mod.exports,data:{rows,activeCount:230,customer:{code:'C1'},totals:{total:2300,paid:460,balance:1840,amount:2300}},company:'Test',who:'Customer',settings:{currency:'AED'},tablePack:tables.tablePack,...utils}); const html=mod.exports.reportBody(); assert.match(html,/HIST-229/); assert.match(html,/Active total/); }
});
test('trial balance, account summary and income/expense retain their complete selected rows and totals', () => {
 const summary = Array.from({length:230},(_,i)=>({code:`A-${i}`,name:`Account-${i}`,type:i%2?'LIABILITY':'ASSET',opening:0,debit:i%2?0:1,credit:i%2?1:0,closing:1}));
 const fin={summary,operatingSummary:summary.map((r,i)=>({...r,type:i%2?'REVENUE':'EXPENSE'})),from:'2026-10-01',to:'2026-10-22',fiscal:{mode:'ledger',view:'post',bridge:[]}};
 for (const tab of ['tb','summary','ie']) { const pack=packs.buildPack(tab,{fin,company:{},currency:'AED',period:'October',summaryCode:'',summaryType:''}); assert.match(pack.fullHtml,/Account-229/); assert.ok(pack.sheets[0].rows.length>=230); }
 const filtered=packs.buildPack('summary',{fin,company:{},currency:'AED',period:'October',summaryCode:'A-229',summaryType:''}); assert.equal(filtered.sheets[0].rows.length,2,'one account and its total'); assert.equal(filtered.sheets[0].rows[0][0],'A-229');
});
