// Fix 677: voucher print — real line counts for narrations, Arabic (RTL and Arabic words), page extras, Voucher Design ticks
// that match the print, and saved balances (legacy receipts, edits, later links, n/a).
import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const appDb = { asStr: x => String(x ?? ''), asNum: x => Number(x || 0), asDate: x => x instanceof Date ? x.toISOString().slice(0,10) : String(x || '').slice(0,10) };
const utils = { formatDate: x => String(x || '').slice(0,10).split('-').reverse().join('/') };
function load(file, mocks = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'), { fileName:file, compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX} }).outputText;
  const mod={exports:{}};
  vm.runInNewContext(code,{module:mod,exports:mod.exports,console,Error,Promise,require(name){
    if(name in mocks)return mocks[name];
    if(name==='@/lib/app-db')return appDb;
    if(name==='@/lib/utils')return utils;
    if(name.startsWith('@/') || name.startsWith('.')) {
      let next=name.startsWith('@/')?'src/'+name.slice(2):path.join(path.dirname(file),name);
      if(!path.extname(next))next+=fs.existsSync(path.join(root,next+'.ts'))?'.ts':'.tsx';
      return load(next,mocks);
    }
    return require(name);
  }});
  return mod.exports;
}
const money = load('src/lib/money.ts');
const common = { '@/lib/money': money };
const vp = load('src/lib/server/voucher-print.ts', common);
const { toSheet } = load('src/lib/print-doc.ts');
const { VoucherPrintSheet, planVoucherPages } = load('src/components/voucher-print.tsx', common);
const { voucherFieldOn, VOUCHER_FIELDS } = load('src/lib/voucher-design.ts');
const ui = { Button: (p) => jsx.jsx('button', { ...p }), Input: (p) => jsx.jsx('input', { ...p }), Select: (p) => jsx.jsx('select', { ...p }), Textarea: (p) => jsx.jsx('textarea', { ...p }) };
const { VoucherDesignFields } = load('src/components/voucher-design-card.tsx', { '@/components/ui': ui, '@/components/image-upload': { ImageUpload: () => null } });

const base = { company_name: 'Example Company LLC', address: 'Office 1204, Business Tower, Sheikh Zayed Road, Dubai, United Arab Emirates, PO Box 12345', phone: '+971 4 000 0000', email: 'accounts@example.test', currency: 'AED', invoice_lang: 'en', invoice_print_opts: '{}', invoice_accent: '#174264', stamp_url: 'data:image/png;base64,AA', signature_url: 'data:image/png;base64,BB' };
const allOn = JSON.stringify({ on: false, vouchers: { receipt: { enabled: true, fields: { partyBefore: true, partyBalance: true }, columns: ['document', 'date', 'total', 'amount', 'balance'], showFooter: true, footer: 'Thank you for your business. '.repeat(5) } } });
const mk = (extra = {}) => toSheet('receipt', { receiptNo: 'RV-00461', receiptDate: '2026-10-23', customerName: 'Customer Name', amount: 2257.5, paymentMethod: 'BANK', cashAccount: 'Main bank', partyBefore: 5000, partyBalance: 2732.5, ...extra });
const markup = (s, doc, kind = 'receipt') => renderToStaticMarkup(jsx.jsx(VoucherPrintSheet, { kind, settings: s, doc }));
const EN = 'Payment against several shipments, adjusted for returns and agreed deductions per the statement. ';
const AR = 'دفعة مقابل شحنات متعددة بعد خصم المرتجعات والخصومات المتفق عليها حسب كشف الحساب. ';
const narration = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const allocs = (n) => Array.from({ length: n }, (_, i) => ({ documentId: 'i' + i, documentNo: 'INV-2026-' + i, date: '2026-10-01', total: 500, allocated: 376.25, remainingBalance: 123.75 }));

test('Fix 677: a note row counts full-width lines (about 90 letters), an invoice row its own column', () => {
  const doc = mk({ description: narration(EN, 900), allocations: allocs(1) });
  const rows = planVoucherPages(base, doc).flatMap((p) => p.items);
  const notes = rows.filter((r) => r.note);
  assert.ok(notes.length >= 5);
  // 9 pt note rows: about 100 letters a full-width line, weighted 0.9 of a 10 pt row line
  for (const r of notes) assert.ok(r.lineWeight <= 0.9 * Math.ceil(r.description.length / 90) + 0.1 && r.lineWeight >= 0.9 * Math.ceil(r.description.length / 115) + 0.1 - 1e-9, `${r.description.length} letters -> ${r.lineWeight} lines`);
  const docRow = rows.find((r) => !r.note && r.description.startsWith('INV-'));
  assert.equal(docRow.lineWeight, 1);
  const longNo = planVoucherPages(base, mk({ allocations: [{ ...allocs(1)[0], documentNo: 'X'.repeat(120) }] })).flatMap((p) => p.items).find((r) => !r.note && r.description.startsWith('X'));
  assert.ok(longNo.lineWeight >= 3, 'a long invoice number wraps inside the 43% column');
  // a 500-letter bilingual narration used to take two pages
  assert.equal(planVoucherPages({ ...base, invoice_lang: 'both' }, mk({ description: narration(EN, 500), allocations: allocs(1) })).length, 1);
  assert.equal(planVoucherPages({ ...base, invoice_lang: 'ar' }, mk({ description: narration(AR, 700), allocations: allocs(1) })).length, 1);
});

test('Fix 677: totals always get a last page, even when the foot leaves no room for a row', () => {
  const pg = load('src/lib/print-paginate.ts');
  const ctx = { itemFontPt: 10, totalsFontPt: 11, halfPage: false, boxed: false, showLogo: true, showBank: false, showTerms: false, repeatHeader: true, voucher: true, hideMoney: false, topMm: 60, expandTable: false, minLastRows: 1, footMm: { last: 200, cont: 10 } };
  const pages = pg.paginatePrintItems([{ description: 'a' }, { description: 'b' }], ctx);
  assert.equal(pages.at(-1).isLast, true);
  assert.equal(pages.flatMap((p) => p.items).length, 2);
});

test('Fix 677: Arabic prints right to left with Arabic words; bilingual prints both; English unchanged', () => {
  const doc = mk({ allocations: allocs(1) });
  const ar = markup({ ...base, invoice_lang: 'ar' }, doc);
  assert.match(ar, /<article[^>]*dir="rtl"[^>]*lang="ar"/);
  assert.match(ar, /ألفان ومائتان وسبعة وخمسون/);
  assert.doesNotMatch(ar, /Two Thousand/);
  const both = markup({ ...base, invoice_lang: 'both' }, doc);
  assert.match(both, /<article[^>]*dir="ltr"/);
  assert.match(both, /Two Thousand Two Hundred Fifty Seven Dirhams/);
  assert.match(both, /<div dir="rtl">ألفان/);
  const en = markup(base, doc);
  assert.match(en, /Two Thousand Two Hundred Fifty Seven Dirhams/);
  assert.doesNotMatch(en, /ألفان/);
  const css = en.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.doesNotMatch(css, /text-align:(left|right)/, 'logical alignment only');
  assert.match(css, /th\{[^}]*text-align:start/);
  assert.match(css, /voucher-num\{text-align:end/);
});

test('Fix 677: vouchers honour page extras (margins, letterhead, fonts, footer line) in print and page plan', () => {
  const pageExtras = { margins: true, topMm: 40, bottomMm: 20, leftMm: 10, rightMm: 10, letterhead: true, fonts: true, fontBody: 'verdana', fontHead: 'georgia', footer: true, footerText: 'Registered office: Dubai', pageNo: true };
  const s = { ...base, invoice_print_opts: JSON.stringify({ pageExtras }) };
  const doc = mk({ description: narration(EN, 2500), allocations: allocs(3) });
  const html = markup(s, doc);
  for (const cls of ['px-margins', 'px-letterhead', 'px-font-body', 'px-font-head', 'px-footer-on']) assert.match(html, new RegExp(`class="[^"]*${cls}`), cls);
  assert.match(html, /--px-top:40mm/);
  assert.match(html, /--px-left:10mm/);
  assert.match(html, /\.voucher-sheet\.px-letterhead \.voucher-brand\{visibility:hidden!important;\}/);
  assert.match(html, /class="px-footer"[^>]*>Registered office: Dubai {3}· {3}Page 1 of \d+</);
  assert.doesNotMatch(html, /class="voucher-page"/, 'the footer page number replaces the voucher page number');
  assert.ok(planVoucherPages(s, doc).length > planVoucherPages(base, doc).length, 'margins and a wider font leave fewer rows a page');
  const plain = markup(base, doc);
  assert.doesNotMatch(plain, /<article class="[^"]*px-|class="px-footer"/);
  assert.match(plain, /class="voucher-page"/);
});

test('Fix 677: Voucher Design ticks show what prints (invoice switches as the fallback)', () => {
  const opts = { logo: false, companyName: true, address: false, phone: true, email: false, showWords: false };
  const card = renderToStaticMarkup(jsx.jsx(VoucherDesignFields, { kind: 'receipt', design: { enabled: true }, disabled: false, fallback: opts, onChange: () => {} }));
  const ticked = (title) => new RegExp(`<input type="checkbox"( checked="")?/>${title}`).exec(card)?.[1] === ' checked=""';
  const titles = Object.fromEntries(VOUCHER_FIELDS);
  for (const [key] of VOUCHER_FIELDS) {
    if (key === 'partyBefore' || key === 'partyBalance') continue;
    assert.equal(ticked(titles[key]), voucherFieldOn({}, key, opts), key);
  }
  assert.equal(ticked('Company logo'), false);
  assert.equal(ticked('Amount in words'), false);
  assert.equal(ticked('Company name'), true);
  const s = { ...base, logo_url: 'data:image/png;base64,LL', invoice_print_opts: JSON.stringify(opts), invoice_doc_layouts: JSON.stringify({ on: false, vouchers: { receipt: { enabled: true } } }) };
  const html = markup(s, mk({ allocations: allocs(1) }));
  assert.doesNotMatch(html, /class="voucher-logo"/);
  assert.doesNotMatch(html, /Amount in words/);
  assert.match(html, /Example Company LLC/);
  assert.doesNotMatch(html, /Office 1204/);
  // an own tick wins over the fallback in both places
  assert.equal(voucherFieldOn({ logo: true }, 'logo', opts), true);
  const own = markup({ ...s, invoice_doc_layouts: JSON.stringify({ on: false, vouchers: { receipt: { enabled: true, fields: { logo: true, words: true } } } }) }, mk({ allocations: allocs(1) }));
  assert.match(own, /class="voucher-logo"/);
  assert.match(own, /Amount in words/);
});

test('Fix 677: missing balances print n/a instead of hiding the row', () => {
  const s = { ...base, invoice_doc_layouts: allOn };
  const html = markup(s, mk({ partyBefore: undefined, partyBalance: undefined, allocations: [{ ...allocs(1)[0], remainingBalance: undefined }] }));
  assert.equal((html.match(/voucher-na/g) || []).length - 1, 3, 'before, after and the invoice balance');
  assert.match(html, /Customer balance before posting/);
  const ar = markup({ ...s, invoice_lang: 'ar' }, mk({ partyBefore: undefined, partyBalance: undefined, allocations: allocs(1) }));
  assert.match(ar, /غير متوفر/);
  const known = markup(s, mk({ allocations: allocs(1) }));
  assert.equal((known.match(/class="voucher-na"/g) || []).length, 0);
  assert.match(known, /5,000\.00/);
});

test('Fix 677: legacy receipts derive balances from prev_balance; PDC receipts and payments have none', () => {
  assert.deepEqual({ ...vp.voucherPartyBalances('receipt', { prev_balance: 500, amount: 100, discount_amount: 10, payment_method: 'CASH' }) }, { partyBefore: 500, partyBalance: 390 });
  assert.deepEqual({ ...vp.voucherPartyBalances('receipt', { prev_balance: 500, amount: 100, payment_method: 'PDC' }) }, {});
  assert.deepEqual({ ...vp.voucherPartyBalances('receipt', { prev_balance: 0, amount: 100, payment_method: 'CHEQUE', pdc_status: 'PENDING' }) }, {});
  assert.deepEqual({ ...vp.voucherPartyBalances('payment', { amount: 100, payment_method: 'CASH' }) }, {});
  assert.deepEqual({ ...vp.voucherPartyBalances('receipt', { prev_balance: 500, amount: 100, print_balances: JSON.stringify({ party: 50, partyBefore: 150 }) }) }, { partyBefore: 150, partyBalance: 50 });
});

test('Fix 677: an edit keeps the posting snapshot unless party, amount, discount or allocations change; a later link keeps old links', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table invoices(id text,customer_id text,balance numeric);
      create table receipts(id text, print_balances jsonb);
      create table receipt_allocations(id text,receipt_id text,invoice_id text,amount numeric);
      create table purchases(id text,supplier_id text,balance numeric);
      create table vendor_payments(id text, print_balances jsonb);
      create table vendor_payment_allocations(id text,payment_id text,purchase_id text,amount numeric);
      insert into invoices values('i1','c1',200),('i2','c1',800);
      insert into receipts values('r1',null);
      insert into receipt_allocations values('a1','r1','i1',300);`);
    const sql = { async query(q, p) { return (await db.query(q, p)).rows; } };
    const read = async () => { const [row] = await sql.query("select print_balances from receipts where id='r1'"); return typeof row.print_balances === 'string' ? JSON.parse(row.print_balances) : row.print_balances; };
    await vp.saveVoucherBalances(sql, 'receipt', 'r1', 'c1', 700, null, 300);
    const posted = await read();
    assert.deepEqual(posted, { party: 700, partyBefore: 1000, documents: { i1: { allocated: 300, balance: 200 } } });
    // later postings move the balances; an edit that changes nothing the balances depend on keeps the posting snapshot
    await db.exec("update invoices set balance=0 where id='i1'");
    const previous = { snapshot: posted, partyId: 'c1', amount: 300, discount: 0 };
    await vp.saveVoucherBalances(sql, 'receipt', 'r1', 'c1', 100, null, 300, previous, { amount: 300, discount: 0 });
    assert.deepEqual(await read(), posted);
    for (const [label, partyId, current] of [['amount', 'c1', { amount: 290, discount: 10 }], ['party', 'c2', { amount: 300, discount: 0 }]]) {
      await vp.saveVoucherBalances(sql, 'receipt', 'r1', partyId, 100, null, 300, previous, current);
      assert.equal((await read()).party, 100, label);
      await sql.query("update receipts set print_balances=$1 where id='r1'", [JSON.stringify(posted)]);
    }
    await db.exec("insert into receipt_allocations values('a2','r1','i2',50)");
    await vp.saveVoucherBalances(sql, 'receipt', 'r1', 'c1', 100, null, 350, previous, { amount: 300, discount: 0 });
    assert.equal((await read()).party, 100, 'allocations changed');
    // a later link: the kept link keeps its posting balance, the new one records the balance after the link, the party stays
    await sql.query("update receipts set print_balances=$1 where id='r1'", [JSON.stringify(posted)]);
    await vp.relinkVoucherBalances(sql, 'receipt', 'r1', 'c1');
    assert.deepEqual(await read(), { party: 700, partyBefore: 1000, documents: { i1: { allocated: 300, balance: 200 }, i2: { allocated: 50, balance: 800 } } });
    // no snapshot stays no snapshot
    await db.exec("insert into vendor_payments values('v1',null); insert into purchases values('p1','s1',10); insert into vendor_payment_allocations values('b1','v1','p1',5)");
    await vp.relinkVoucherBalances(sql, 'payment', 'v1', 's1');
    const [v] = await sql.query("select print_balances from vendor_payments where id='v1'");
    assert.equal(v.print_balances, null);
  } finally { await db.close(); }
});

test('Fix 677: the server saves and links wire the snapshot rules', () => {
  for (const [file, kind] of [['src/lib/server/sales.ts', 'receipt'], ['src/lib/server/purchases.ts', 'payment']]) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(src, new RegExp(`saveVoucherBalances\\(sql, "${kind}", [^;]*previousPosting, \\{ amount, discount: discountAmount \\}\\)`));
    assert.match(src, new RegExp(`relinkVoucherBalances\\(sql, "${kind}"`));
    assert.doesNotMatch(src, /print_balances - 'documents'/);
    assert.match(src, new RegExp(`voucherPartyBalances\\("${kind}", r\\)`));
  }
});

test('Fix 677: long English, Arabic and bilingual narrations print without overflow or half-empty pages (Chromium)', { skip: BROWSER_SKIP }, async (t) => {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright not installed'); return; }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
    await page.emulateMedia({ media: 'print' });
    const extras = JSON.stringify({ pageExtras: { margins: true, topMm: 20, bottomMm: 10, leftMm: 8, rightMm: 8, footer: true, footerText: 'Footer', pageNo: true } });
    const cases = [];
    for (const lang of ['en', 'ar', 'both']) for (const len of [300, 900, 1800, 3500]) for (const px of [false, true]) cases.push({ lang, len, px });
    for (const c of cases) {
      const s = { ...base, invoice_lang: c.lang, invoice_doc_layouts: allOn, ...(c.px ? { invoice_print_opts: extras } : {}) };
      const doc = mk({ discountAmount: 10, description: narration(c.lang === 'ar' ? AR : EN, c.len), notes: narration(EN, Math.floor(c.len / 3)), allocations: allocs(4) });
      const pages = planVoucherPages(s, doc);
      await page.setContent('<!doctype html><html><body style="margin:0">' + markup(s, doc) + '</body></html>');
      const sheets = await page.evaluate(() => [...document.querySelectorAll('.voucher-sheet')].map((a) => {
        const top = a.getBoundingClientRect().top;
        const mm = (px) => (px * 25.4) / 96;
        const body = [...a.children].filter((el) => !el.classList.contains('voucher-page') && !el.classList.contains('px-footer') && el.tagName !== 'STYLE');
        const pad = parseFloat(getComputedStyle(a).paddingBottom);
        const head = a.querySelector('thead, .voucher-parties');
        const headEnd = mm((a.querySelector('thead') || head).getBoundingClientRect().bottom - top);
        return { height: mm(a.getBoundingClientRect().height), end: mm(body.at(-1).getBoundingClientRect().bottom - top), limit: mm(a.getBoundingClientRect().height - pad), headEnd };
      }));
      const name = `${c.lang} ${c.len} letters${c.px ? ' with page extras' : ''}`;
      assert.equal(sheets.length, pages.length, name);
      assert.ok(pages.at(-1).isLast, `${name}: the last page carries the totals`);
      sheets.forEach((sh, i) => {
        assert.ok(sh.height <= 297.6, `${name}: page ${i + 1} is ${sh.height.toFixed(1)} mm tall (overflow)`);
        assert.ok(sh.end <= sh.limit + 0.5, `${name}: page ${i + 1} content ends at ${sh.end.toFixed(1)} mm, below the bottom margin`);
        // a page break is only right when what the next page holds below its table head would not have fitted in this page's gap
        if (i < sheets.length - 1) {
          const gap = sh.limit - sh.end;
          const next = sheets[i + 1].end - sheets[i + 1].headEnd;
          // 17 mm (Fix 774: the ink saver is on by default, its thinner lines make the real rows 0.3 mm shorter than the plan assumed; the plan
          // is unchanged and still never overflows). 16 mm: the page plan's safety (row and foot estimates round up so a page never overflows). It was 15 mm until Fix 753 gave the
          // receipt table shorter column headings: the next page then measures 0.6 mm less, the plan is unchanged and still never overflows.
          assert.ok(gap < next + 17, `${name}: page ${i + 1} leaves ${gap.toFixed(1)} mm blank but page ${i + 2} holds only ${next.toFixed(1)} mm`);
        }
      });
    }
  } finally { await browser.close(); }
});
