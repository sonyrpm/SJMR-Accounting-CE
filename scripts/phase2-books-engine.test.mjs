import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createEngine as original, enginePaths } from '../desktop/books-engine-client.mjs';
import { createEngine as throughInterface, BOOKS_ENGINE_CONTRACT } from '../desktop/books-engine-interface.mjs';

const options = enginePaths(path.resolve('.'));
function canonical(value) {
  if (value instanceof Date) return { type: 'date', value: value.toISOString() };
  if (value instanceof Uint8Array) return { type: 'bytes', value: [...value] };
  if (typeof value === 'bigint') return { type: 'bigint', value: String(value) };
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
async function snapshot(engine) {
  return canonical({
    rows: await engine.query('select * from ledger order by id'),
    columns: await engine.query("select column_name,data_type,is_nullable,column_default from information_schema.columns where table_name='ledger' order by ordinal_position"),
    sequence: await engine.query('select last_value,is_called from ledger_id_seq'),
  });
}
for (const inThread of [false, true]) {
  test(`Phase 2 A/B ${inThread ? 'thread' : 'worker'}: types, transactions, sequence, physical archive and reopen`, async () => {
    const snapshots = [];
    for (const factory of [original, throughInterface]) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'psql-phase2-ab-'));
      let engine = factory({ ...options, dir: directory, flushOff: true }, { inThread });
      try {
        await engine.waitReady;
        assert.equal(engine.kind, inThread ? 'thread' : 'worker');
        await engine.exec('create table ledger(id serial primary key,n numeric(30,9),big bigint,d date,ts timestamptz,b bytea,j jsonb,a integer[],label text unique)');
        await engine.query('insert into ledger(n,big,d,ts,b,j,a,label) values($1,$2,$3,$4,$5,$6,$7,$8)', [
          '12345678901234567890.123456789', '9223372036854775807', '2026-10-28', '2026-10-28T12:34:56.123456Z', new Uint8Array([0, 255]), '{"b":2,"a":1}', '{1,NULL,3}', 'دفتر लेखा',
        ]);
        await assert.rejects(engine.transaction(async tx => { await tx.query("insert into ledger(label) values('rolled back')"); throw new Error('rollback sentinel'); }), /rollback sentinel/);
        await engine.transaction(async tx => { await tx.exec('savepoint point_one'); await tx.query("insert into ledger(label) values('discarded')"); await tx.exec('rollback to point_one'); });
        await assert.rejects(engine.query('insert into ledger(label) values($1)', ['دفتر लेखा']), e => e.code === '23505' && !!e.detail && !!e.constraint);
        await assert.rejects(engine.query('selec 1'), e => e.code === '42601' && !!e.position);
        // Explicitly exercise sequence state where nextval has not yet been called.
        await engine.query("select setval('ledger_id_seq',42,false)");
        const expected = await snapshot(engine);
        const archive = await engine.dumpDataDir('gzip');
        const restored = throughInterface({ ...options, memory: true, loadDataDir: archive }, { inThread });
        try { await restored.waitReady; assert.deepEqual(await snapshot(restored), expected); }
        finally { await restored.close(); }
        await engine.close();
        engine = throughInterface({ ...options, dir: directory, flushOff: true }, { inThread });
        await engine.waitReady;
        assert.deepEqual(await snapshot(engine), expected);
        snapshots.push(expected);
      } finally { await engine.close(); fs.rmSync(directory, { recursive: true, force: true }); }
    }
    assert.deepEqual(snapshots[1], snapshots[0], 'Canonical before/after values must have zero differences');
  });
}

test('Phase 2 refuses native selection before any database path is opened', () => {
  assert.equal(BOOKS_ENGINE_CONTRACT.backend, 'pglite');
  assert.throws(() => throughInterface({ ...options, dir: '/path-that-must-not-be-opened' }, { backend: 'native' }), { code: 'ENGINE_BACKEND_UNAVAILABLE' });
});

test('Phase 2 runtime file is included in every existing package list', () => {
  const windows = fs.readFileSync('scripts/pack-windows.mjs', 'utf8');
  const electron = fs.readFileSync('scripts/pack-electron.mjs', 'utf8');
  assert.equal((windows.match(/"books-engine-interface\.mjs"/g) || []).length, 4);
  assert.equal((electron.match(/"books-engine-interface\.mjs"/g) || []).length, 2);
});
