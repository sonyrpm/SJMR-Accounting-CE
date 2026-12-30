import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const root = process.env.SJMR_DEPENDENCY_TEST_ROOT || fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const ExcelJS = require('exceljs');
const excelRequire = createRequire(require.resolve('exceljs/package.json'));

// Maintenance acceptance: exercise ExcelJS's own dependency paths, not a second independently installed ZIP/CSV library.
test('dependency maintenance: the lock contains no reported unsupported packages and ESLint is supported', async () => {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [name, row] of Object.entries(lock.packages)) assert.ok(!row.deprecated, `${name}: ${row.deprecated}`);
  assert.match(lock.packages['node_modules/eslint'].version, /^10\./);
  for (const [key, row] of Object.entries(lock.packages)) {
    if (key.endsWith('/glob')) assert.ok(Number(row.version.split('.')[0]) >= 14, 'supported patched Glob');
  }
  // Community Edition: no WhatsApp library, so no package needs an install script approval.
  assert.equal(lock.packages['node_modules/@whiskeysockets/baileys'], undefined);
  assert.equal(pkg.allowScripts, undefined);
});

test('dependency maintenance: CSV preserves quoted text, newlines, Unicode, zero and numeric values', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('CSV');
  const expected = [['Name', 'Amount', 'Notes'], ['Water, treatment', 1234.56, 'He said "checked"\nSecond line'], ['عربي', 0, 'Can / NOS']];
  for (const row of expected) sheet.addRow(row);
  const bytes = await book.csv.writeBuffer();
  const restored = new ExcelJS.Workbook();
  const actual = await restored.csv.read(Readable.from([bytes]));
  assert.deepEqual(actual.getRows(1, 3).map((row) => row.values.slice(1)), expected);
});

test('dependency maintenance: streaming XLSX writer and reader preserve rows, shared strings, formulas and styles', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'sjmr-dependency-xlsx-'));
  try {
    const filename = path.join(folder, 'sample.xlsx');
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename, useStyles: true, useSharedStrings: true });
    const sheet = book.addWorksheet('Books');
    sheet.addRow(['Item', 'Quantity', 'Total']).commit();
    const row = sheet.addRow(['Repeated item', 2, { formula: 'B2*125.25', result: 250.5 }]);
    row.getCell(3).numFmt = '#,##0.00'; row.commit();
    sheet.addRow(['Repeated item', 0, 0]).commit();
    await book.commit();
    const loaded = new ExcelJS.Workbook(); await loaded.xlsx.readFile(filename);
    assert.equal(loaded.worksheets[0].getCell('C2').value.result, 250.5);
    assert.equal(loaded.worksheets[0].getCell('C2').numFmt, '#,##0.00');
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, { sharedStrings: 'cache', styles: 'cache' });
    const rows = [];
    for await (const worksheet of reader) for await (const current of worksheet) rows.push(current.values.slice(1));
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], ['Item', 'Quantity', 'Total']);
    assert.equal(rows[1][0], 'Repeated item');
    assert.equal(rows[1][2].result, 250.5);
    assert.deepEqual(rows[2], ['Repeated item', 0, 0]);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('dependency maintenance: the scoped archiver glob helper and ZIP reader retain file contents', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'sjmr-dependency-zip-'));
  try {
    await mkdir(path.join(folder, 'nested'));
    await writeFile(path.join(folder, 'keep.txt'), 'Top row');
    await writeFile(path.join(folder, 'nested', 'keep.txt'), 'Unicode عربي');
    await writeFile(path.join(folder, 'nested', 'skip.txt'), 'Not included');
    const archiverRequire = createRequire(excelRequire.resolve('archiver'));
    const utils = archiverRequire('archiver-utils');
    assert.deepEqual(utils.file.expand({ cwd: folder, nodir: true }, ['**/*.txt', '!**/skip.txt']).sort(), ['keep.txt', 'nested/keep.txt']);
    const archive = excelRequire('archiver')('zip');
    const chunks = [];
    const finished = new Promise((resolve, reject) => { archive.on('data', (chunk) => chunks.push(chunk)); archive.on('end', resolve); archive.on('error', reject); });
    archive.glob('**/*.txt', { cwd: folder, ignore: ['**/skip.txt'] });
    await archive.finalize(); await finished;
    const opened = await excelRequire('unzipper').Open.buffer(Buffer.concat(chunks));
    const content = {};
    for (const entry of opened.files) if (entry.type === 'File') content[entry.path] = (await entry.buffer()).toString('utf8');
    assert.deepEqual(content, { 'keep.txt': 'Top row', 'nested/keep.txt': 'Unicode عربي' });
  } finally { await rm(folder, { recursive: true, force: true }); }
});


test('Fix 935: every optional library that unzipper names is either installed or left out by the program build', async () => {
  const dir = path.dirname(excelRequire.resolve('unzipper'));
  const { readdir, readFile } = await import('node:fs/promises');
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.js') && !f.includes('node_modules'));
  const named = new Set();
  for (const f of files) for (const m of (await readFile(path.join(dir, f), 'utf8')).matchAll(/require\(['"]([^.'"][^'"]*)['"]\)/g)) named.add(m[1]);
  const { builtinModules } = await import('node:module');
  const missing = [...named].filter((n) => !builtinModules.includes(n.replace(/^node:/, '')) && (() => { try { createRequire(path.join(dir, 'x.js')).resolve(n); return false; } catch { return true; } })());
  const vite = await readFile(path.join(root, 'vite.config.ts'), 'utf8');
  for (const n of missing) assert.ok(vite.includes(`id === "${n}"`), `${n} would stop the program build`);
});

test('dependency maintenance: the upgraded linter still rejects conditional hooks and warns about missing dependencies', async () => {
  const { ESLint } = require('eslint');
  const eslint = new ESLint({ cwd: root, overrideConfigFile: path.join(root, 'eslint.config.mjs') });
  const [result] = await eslint.lintText(`import { useEffect, useState } from 'react';
export function Probe({ flag, value }) {
  if (flag) useState(0);
  useEffect(() => { console.log(value); }, []);
  return null;
}`, { filePath: path.join(root, 'src', 'dependency-maintenance-probe.tsx') });
  assert.ok(result.messages.some((m) => m.ruleId === 'react-hooks/rules-of-hooks' && m.severity === 2));
  assert.ok(result.messages.some((m) => m.ruleId === 'react-hooks/exhaustive-deps' && m.severity === 1));
});

test('dependency maintenance: Nitro resolves its compatible cache peer and round-trips stored values', async () => {
  const fromNitro = createRequire(require.resolve('nitro/package.json'));
  const { createStorage } = fromNitro('unstorage');
  const cache = fromNitro('unstorage/drivers/lru-cache').default;
  const storage = createStorage({ driver: cache({ max: 2 }) });
  try {
    await storage.setItem('check', { amount: 123.45, text: 'Synthetic cache value' });
    assert.deepEqual(await storage.getItem('check'), { amount: 123.45, text: 'Synthetic cache value' });
    await storage.removeItem('check');
    assert.equal(await storage.getItem('check'), null);
  } finally { await storage.dispose(); }
});
