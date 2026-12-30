import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

const root = path.resolve(import.meta.dirname, '..');
function load(file, deps, globals = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require(name) { assert.ok(name in deps, name); return deps[name]; }, console, Error, Promise, Uint8Array, Blob, atob, ...globals });
  return module.exports;
}
// a computer: no iPhone, no Android app
const iphone = { isIphone: () => false, printsAsPdf: () => false, offerFile: () => assert.fail('only an iPhone is offered a file') };
const tick = () => new Promise(resolve => setImmediate(resolve));
function exportFixture(blocked = '') {
  const events = [], errors = [];
  const api = load('src/lib/report-export.ts', {
    '@/lib/tax-id-label': { taxIdLabel: () => 'TRN' }, '@/lib/utils': { formatCurrency: String },
    '@/lib/wait-note': { withWait: async (_text, work) => work() }, '@/lib/report-design': { activeReportDesign: () => ({}), reportUser: () => '' }, '@/lib/report-platform': { platformDocumentHtml: () => '' }, '@/lib/resource-guard': { heavyJobBlocked: async () => blocked, printSizeVerdict: h => h.length > 6_000_000 ? 'too large' : '' },
  }, { window: { dispatchEvent: e => events.push(e) }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } } });
  return { api, events, errors };
}
test('report Print requests a visible report preview without creating or printing a child frame', async () => {
  const f = exportFixture(); f.api.printHtml('Trial balance', '<h1>Trial balance</h1>', { onError: x => f.errors.push(x) }); await tick();
  assert.equal(f.events.length, 1); assert.equal(f.events[0].type, 'sjmr-report-preview');
  assert.equal(f.events[0].detail.title, 'Trial balance'); assert.equal(f.events[0].detail.html, '<h1>Trial balance</h1>'); assert.equal(f.errors.length, 0);
});
test('resource and document size limits still block report output before opening', async () => {
  for (const [f, html, reason] of [[exportFixture('busy'), 'report', 'busy'], [exportFixture(), 'x'.repeat(6_000_001), 'too large']]) {
    f.api.printHtml('Report', html, { onError: x => f.errors.push(x) }); await tick();
    assert.equal(f.events.length, 0); assert.equal(f.errors[0], reason);
  }
});
function pdfFixture(fail = false) {
  const requests = [], downloads = [];
  const window = { setTimeout: () => 0 };
  const document = { createElement: tag => { assert.equal(tag, 'a'); return { click() { downloads.push(this.download); }, remove() {} }; }, body: { appendChild() {} } };
  const api = load('src/lib/pdf-service.ts', { '@/lib/iphone': iphone, '@/lib/wait-note': { withWait: async (_text, work) => work() }, '@/lib/local-auth': { netSessionId: () => 'test-company-session' }, '@/components/received-stamp': { positionReceivedStamp() {} } }, {
    window, document, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (url === '/sjmr-desktop.json') return { ok: true, json: async () => ({ installed: true }) };
      if (url === '/__desktop/pdf-warm') return { ok: true, json: async () => ({}) };
      assert.equal(url, '/__desktop/save-pdf');
      return { ok: !fail, json: async () => fail ? { ok: false, error: 'PDF renderer unavailable' } : { ok: true, filename: 'Trial balance.pdf', opened: false, pdfBase64: Buffer.from('%PDF-1.4\nTest PDF').toString('base64') } };
    },
  });
  return { api, requests, downloads };
}
test('report PDF uses the invoice renderer endpoint and downloads its PDF on the requesting device', async () => {
  const f = pdfFixture(); const result = await f.api.saveReportPdf({ filename: 'Trial balance.pdf', html: '<h1>Company A report</h1>' });
  assert.equal(result.ok, true); assert.deepEqual(f.downloads, ['Trial balance.pdf']);
  const request = f.requests.find(x => x.url === '/__desktop/save-pdf');
  assert.equal(request.init.headers['x-sjmr-net-session'], 'test-company-session');
  const body = JSON.parse(request.init.body); assert.equal(body.html, '<h1>Company A report</h1>'); assert.equal(body.module, 'Report'); assert.equal(body.open, false);
});
test('report PDF returns renderer errors instead of reporting a successful export', async () => {
  const f = pdfFixture(true); const result = await f.api.saveReportPdf({ filename: 'Report.pdf', html: 'report' });
  assert.equal(result.ok, false); assert.equal(result.error, 'PDF renderer unavailable'); assert.equal(f.downloads.length, 0);
});
function nodes(v) { return Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === 'object' ? [v, ...nodes(v.props?.children)] : []; }
function label(v) { return typeof v === 'string' ? v : Array.isArray(v) ? v.map(label).join('') : v?.props ? label(v.props.children) : ''; }
function previewFixture(pdfResult = { ok: true }) {
  const state = [], effects = [], cleanups = [], saved = [], classes = new Set(), listeners = new Map(); let cursor = 0, first = true, printed = 0;
  const shadow = { children: [], replaceChildren(...children) { this.children = children; }, querySelectorAll: () => [] };
  const host = { shadowRoot: null, attachShadow() { return this.shadowRoot = shadow; } };
  const document = { activeElement: null, body: { style: { overflow: '' }, classList: { contains: x => classes.has(x), add: x => classes.add(x), remove: x => classes.delete(x) } }, fonts: { ready: Promise.resolve() }, createElement: () => ({}) };
  const doc = { querySelectorAll: () => [], head: { querySelectorAll: () => [] }, body: { cloneNode: () => ({ reportBody: true }) } };
  const window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), print: () => printed++, setTimeout: () => 0 };
  const React = { useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial; return [state[i], value => { state[i] = value; }]; }, useRef(initial) { const i = cursor++; return state[i] ??= { current: initial }; }, useEffect(fn) { if (first) effects.push(fn); } };
  const api = load('src/components/report-preview.tsx', { '@/lib/iphone': iphone, react: React, 'react-dom': { createPortal: tree => tree }, 'react/jsx-runtime': jsx, 'lucide-react': { X: 'icon' }, '@/components/ui': { Button: 'button' }, '@/lib/dialog-keys': { confirmDialogOpen: () => false }, '@/lib/wait-note': { withWait: async (_text, work) => work() }, '@/lib/report-design': { activeReportDesign: () => ({}), reportUser: () => '' }, '@/lib/resource-guard': { heavyJobBlocked: async () => '', printSizeVerdict: () => '' }, '@/lib/pdf-service': { saveReportPdf: async opts => { saved.push(opts); return pdfResult; }, reportPdfData: async () => ({ ok: false }) }, '@/components/whatsapp-preview-send': { PreviewWhatsApp: () => null }, '@/lib/whatsapp-draft': { reportDraftText: t => t } }, { document, window, DOMParser: class { parseFromString() { return doc; } }, HTMLElement: class {} });
  const render = () => { cursor = 0; const tree = api.ReportPreview({ title: 'Trial balance', html: '<h1>Report</h1>', onClose() {} }); if (first) { for (const n of nodes(tree)) { if (n.props?.ref && n.type === 'div') n.props.ref.current = host; if (n.props?.ref && n.type === 'button') n.props.ref.current = { focus() {} }; } for (const effect of effects) cleanups.push(effect()); first = false; } return tree; };
  return { render, saved, shadow, get printed() { return printed; }, cleanup() { cleanups.forEach(fn => fn?.()); }, classes };
}
test('report preview mounts report content in the main document and Print calls the invoice/Android window hook', async () => {
  const f = previewFixture(); f.render(); await tick(); const tree = f.render();
  assert.equal(f.shadow.children.at(-1).reportBody, true); assert.equal(nodes(tree).some(x => x.type === 'iframe'), false);
  const print = nodes(tree).find(x => x.type === 'button' && label(x) === 'Print'); assert.equal(print.props.disabled, false); print.props.onClick(); assert.equal(f.printed, 1);
  const pdf = nodes(tree).find(x => x.type === 'button' && label(x) === 'Save PDF'); pdf.props.onClick(); await tick();
  assert.equal(f.saved.length, 1); assert.equal(f.saved[0].html, '<h1>Report</h1>'); assert.equal(f.printed, 1, 'PDF must not trigger Print');
  f.cleanup(); assert.equal(f.classes.has('print-preview-open'), false);
});
test('failed report export is visible in the preview and the button becomes available again', async () => {
  const f = previewFixture({ ok: false, error: 'Not connected to main PC' }); f.render(); await tick();
  nodes(f.render()).find(x => x.type === 'button' && label(x) === 'Save PDF').props.onClick(); await tick();
  const tree = f.render(); assert.match(label(tree), /Not connected to main PC/); assert.equal(nodes(tree).find(x => x.type === 'button' && label(x) === 'Save PDF').props.disabled, false);
  f.cleanup();
});
test('the existing invoice preview host receives report Print events and keeps invoice handling available', () => {
  const state = [], effects = [], listeners = new Map(); let cursor = 0, first = true;
  const React = { useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial; return [state[i], v => { state[i] = v; }]; }, useEffect(fn) { if (first) effects.push(fn); }, useRef: (v) => ({ current: v ?? null }) };
  const deps = { '@/lib/iphone': iphone, '@/components/adjustment-print': {}, '@/lib/withholding': {}, react: React, 'react/jsx-runtime': jsx, '@tanstack/react-query': { useQuery: () => ({}), useQueryClient: () => ({}) }, '@/lib/server/delivery': {}, '@/lib/use-app': { useApp: () => ({ can: () => true }) }, '@/lib/delivery-with-invoice': {}, 'lucide-react': {}, '@/components/ui': {}, '@/components/print-at-office': {}, '@/components/simple-receipt-preview-tick': { SimpleReceiptPreviewTick: () => null }, '@/lib/doc-layouts': { parseDocLayouts: () => ({}) }, '@/lib/simple-receipt': { clampReceiptCopies: (n) => Number(n) || 1, RECEIPT_MAX_COPIES: 4, receiptCopySheets: () => [] }, '@/components/print-sheet': {}, '@/components/journal-print': {}, '@/lib/invoice-theme': {}, '@/lib/pdf-service': {}, '@/lib/print-doc': {}, '@/lib/print-preview': { PRINT_PREVIEW_EVENT: 'invoice-preview' }, '@/lib/dialog-keys': {}, '@/lib/server/sales': {}, '@/components/report-preview': { ReportPreview: 'report-preview' }, '@/lib/report-export': { REPORT_PREVIEW_EVENT: 'sjmr-report-preview' }, '@/components/whatsapp-preview-send': { PreviewWhatsApp: () => null, PreviewInternalCopy: () => null }, '@/lib/whatsapp-draft': { draftText: () => '', firstWhatsAppNumber: () => '' } };
  const api = load('src/components/print-preview-host.tsx', deps, { window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) } });
  const render = () => { cursor = 0; const tree = api.PrintPreviewHost(); if (first) { effects.forEach(fn => fn()); first = false; } return tree; };
  assert.equal(render(), null); assert.equal(typeof listeners.get('invoice-preview'), 'function');
  listeners.get('sjmr-report-preview')({ detail: { title: 'Ledger', html: '<h1>Ledger</h1>' } });
  const tree = render(); assert.equal(tree.type, 'report-preview'); assert.equal(tree.props.html, '<h1>Ledger</h1>');
  tree.props.onClose(); assert.equal(render(), null);
});
test('main report Print and PDF use different handlers, with PDF calling the invoice PDF service', () => {
  const source = fs.readFileSync(path.join(root, 'src/routes/_authed/reports.tsx'), 'utf8');
  assert.match(source, /onClick=\{printReport\}><Printer/);
  assert.match(source, /onClick=\{exportPdf\}><FileText/);
  const start = source.indexOf('function exportPdf()');
  assert.ok(start >= 0); const body = source.slice(start, source.indexOf('function openPreview()', start));
  assert.match(body, /await saveReportPdf\(/); assert.doesNotMatch(body, /printHtml\(/);
});
