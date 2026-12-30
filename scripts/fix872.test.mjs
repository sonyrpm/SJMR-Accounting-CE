import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { rolldown } from 'rolldown';
import { decryptBooksJson, encodeBooksBackup } from '../desktop/backup-codec.mjs';
const root = path.resolve(import.meta.dirname, '..');

test('Fix 872: a backup built in pieces is the same text, encrypted and plain, and the main PC keeps answering', async () => {
  const file = { version: 1, gone: undefined, 'a"b': { x: [1, undefined] }, tables: {
    settings: [{ id: 'company', backup_encryption_enabled: false }], empty: [], none: undefined, odd: null, holes: [undefined, 1],
    rows: Array.from({ length: 1001 }, (_, i) => ({ i, text: 'é\u2028😀"\\', nothing: null, gone: undefined, at: new Date(0) })),
  }, last: 1 };
  assert.equal(await encodeBooksBackup(file), JSON.stringify(file));
  file.tables.settings[0].backup_encryption_enabled = true;
  const sealed = await encodeBooksBackup(file);
  assert.equal(JSON.stringify(JSON.parse(sealed)), sealed);
  assert.equal(await decryptBooksJson(sealed), JSON.stringify(file));
  for (const odd of [{ tables: null }, { tables: [1] }, { kind: 'sjmr-safety-copy', archive: 'AAAA' }]) assert.equal(await decryptBooksJson(await encodeBooksBackup(odd)), JSON.stringify(odd));

  const big = { tables: { settings: [{ id: 'company' }], voucher_lines: Array.from({ length: 90_000 }, (_, i) => ({ id: `v${i}`, voucher_id: `x${i}`, debit: i / 100, narration: `Line text for entry number ${i}` })) } };
  let turns = 0, on = true;
  const count = () => { turns += 1; if (on) setImmediate(count); };
  setImmediate(count);
  // CE Fix 16: the test keeps its own clock (10 ms pass between two looks), so the result is the same on a slow and on a fast PC
  const real = Date.now;
  let clock = real();
  Date.now = () => (clock += 10);
  try { await encodeBooksBackup(big); } finally { Date.now = real; on = false; }
  assert.ok(turns >= 400, `other requests got ${turns} turns while 450 pieces were written`);
});

const PAGE = `
import * as db from ${JSON.stringify(path.join(root, 'src/lib/db-manage.ts'))};
window.db = db;
const proto = IDBObjectStore.prototype, read = { full: 0, all: 0 };
window.read = read;
const get = proto.get, getAll = proto.getAll;
proto.get = function (k) { if (this.transaction.db.name.endsWith('backup-vault')) read.full += 1; return get.call(this, k); };
proto.getAll = function (...a) { if (this.transaction.db.name.endsWith('backup-vault')) read.all += 1; return getAll.apply(this, a); };
const open = (name) => new Promise((r, j) => { const q = indexedDB.open(name, 1); q.onupgradeneeded = () => q.result.createObjectStore('backups', { keyPath: 'id' }); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
window.edit = async (name, fn) => { const d = await open(name); await new Promise((r, j) => { const t = d.transaction('backups', 'readwrite'); fn(t.objectStore('backups')); t.oncomplete = r; t.onerror = () => j(t.error); }); d.close(); };
window.reads = () => { const r = { ...read }; read.full = 0; read.all = 0; return r; };
`;
const mocks = {
  '@/lib/lan-sql': 'export const booksStatus=async()=>({companyId:window.company||""});export const lanAuthHeaders=async()=>({});',
  '@/lib/local-db': 'export const getLocalSql=async()=>({});export const requestEmptySeed=()=>{};export const resetLocalSql=async()=>{};export const wipeBooksIdb=async()=>{};',
  '@/lib/local-backup': `export const booksFileName=(c)=>c+"-backup.sjmr.bak";export const exportBooks=async()=>window.books;export const getSavedFolderHandle=async()=>null;
export const importBooks=async(f)=>{window.restored=f;};export const openCompanyIdOrEmpty=async()=>window.company||"";`,
  '@/lib/local-auth': 'export const lanHeaders=async()=>({});export const persistLocalUser=()=>{};export const readLocalUser=()=>null;export const getLocalUser=()=>null;',
  '@/lib/tax/backup-country': 'export const assertBackupCountry=()=>{};',
  '@/lib/server/books-admin': 'export const booksIdentity=async()=>({name:"Al Noor",id:window.company||"main",hasData:true});export const booksCountry=async()=>({});',
};

test('Fix 872: the list of saved copies never reads their content again; restore and download read one copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjmr-fix872-'));
  let browser, server;
  try {
    const entry = path.join(dir, 'entry.ts');
    fs.writeFileSync(entry, PAGE);
    const bundle = await rolldown({ input: entry, platform: 'browser', cwd: root, plugins: [{ name: 'mocks',
      resolveId(id) { if (id in mocks) return `\0m:${id}`; if (id.startsWith('@/')) for (const e of ['', '.ts', '.tsx', '.mjs', '/index.ts']) { const f = path.join(root, 'src', id.slice(2) + e); if (fs.existsSync(f) && fs.statSync(f).isFile()) return f; } return null; },
      load(id) { return id.startsWith('\0m:') ? mocks[id.slice(3)] : null; } }] });
    const js = (await bundle.generate({ format: 'iife', codeSplitting: false })).output[0].code;
    await bundle.close();
    server = http.createServer((req, res) => { if (req.url.startsWith('/__desktop')) { res.statusCode = 404; return res.end('{}'); } res.setHeader('content-type', req.url === '/a.js' ? 'text/javascript' : 'text/html; charset=utf-8'); res.end(req.url === '/a.js' ? js : '<!doctype html><script src="/a.js"></script>'); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    // copies written by the program before this fix: two companies, one plain copy without a size, one row without a company
    await page.evaluate(async () => {
      const body = (n) => JSON.stringify({ app: 'sjmr-accounting', version: 1, tables: { settings: [{ id: 'company', company_name: 'Al Noor' }], n } });
      await window.edit('sjmr-backup-vault', (s) => { for (let i = 1; i <= 6; i += 1) s.put({ id: `${1000 + i}`, name: `copy ${i}`, createdAt: `2026-12-0${i}T00:00:00.000Z`, sizeBytes: i === 1 ? 0 : 100 + i, json: body(i), companyId: i % 2 ? 'main' : 'shop' }); });
    });
    const list = () => page.evaluate(async () => (await window.db.listVaultBackups()).map((b) => [b.id, b.name, b.sizeBytes, 'json' in b, b.encrypted]));
    const reads = () => page.evaluate(() => window.reads());
    const first = await list();
    assert.deepEqual(first.map((r) => r[0]), ['1005', '1003', '1001'], 'this company only, newest first');
    assert.ok(first.every((r) => r[2] > 100 && r[3] === false && r[4] === false));
    assert.deepEqual(await reads(), { full: 6, all: 0 }, 'the first look opens each copy once, one at a time');
    assert.deepEqual(await list(), first); await page.reload();
    assert.deepEqual(await list(), first);
    assert.deepEqual(await reads(), { full: 0, all: 0 }, 'no copy is opened again, also after a restart');

    // an older program wrote one copy and removed another
    await page.evaluate(() => window.edit('sjmr-backup-vault', (s) => { s.delete('1003'); s.put({ id: '1007', name: 'copy 7', createdAt: '2026-12-07T00:00:00.000Z', sizeBytes: 5, json: '{"tables":{}}', companyId: 'main' }); }));
    assert.deepEqual((await list()).map((r) => r[0]), ['1007', '1005', '1001']);
    assert.deepEqual(await reads(), { full: 1, all: 0 });

    // a new backup is in the list, restores, and only that copy is opened
    await page.evaluate(() => { window.books = { app: 'sjmr-accounting', version: 1, tables: { settings: [{ id: 'company', company_name: 'Al Noor' }], customers: [{ id: 'c1' }] } }; });
    const saved = await page.evaluate(async () => { const r = await window.db.saveBackupToVault(); return [r.id, r.encrypted, r.sizeBytes]; });
    assert.equal(saved[1], true);
    const now = await list();
    assert.deepEqual([now[0][0], now[0][2], now[0][4], now.length], [saved[0], saved[2], true, 4]);
    await reads();
    await page.evaluate((id) => window.db.restoreFromVault(id, ''), saved[0]);
    assert.deepEqual(await page.evaluate(() => window.restored.tables.customers), [{ id: 'c1' }]);
    assert.deepEqual(await reads(), { full: 1, all: 0 });
    const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.db.downloadVaultBackup('1005'))]);
    assert.equal(JSON.parse(fs.readFileSync(await file.path(), 'utf8')).tables.n, 5);
    assert.match(await page.evaluate(() => window.db.restoreFromVault('1002', '').then(() => 'done', (e) => e.message)), /not found/, 'a copy of the other company is not restored here');

    // the list store cannot be used: the copies are still listed
    await page.evaluate(() => { const o = indexedDB.open.bind(indexedDB); indexedDB.open = (n, v) => { if (n === 'sjmr-backup-list') throw new Error('blocked'); return o(n, v); }; });
    assert.equal((await list()).length, 4);

    // 20 copies are kept, and the list drops the surplus with them
    await page.reload();
    await page.evaluate(async () => { window.books = { app: 'sjmr-accounting', version: 1, tables: { settings: [{ id: 'company' }] } }; for (let i = 0; i < 18; i += 1) { await window.db.saveBackupToVault(); await new Promise((r) => setTimeout(r, 2)); } });
    const full = await list();
    assert.equal(full.length, 20); assert.ok(!full.some((r) => r[0] === '1001'));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Fix 872: wiring', () => {
  const lib = fs.readFileSync(path.join(root, 'src/lib/db-manage.ts'), 'utf8');
  assert.equal(lib.split('.getAll()').length - 1, 1, 'only the small list is read whole');
  for (const page of ['backup']) assert.doesNotMatch(fs.readFileSync(path.join(root, `src/routes/_authed/${page}.tsx`), 'utf8'), /b\.json/);
});
