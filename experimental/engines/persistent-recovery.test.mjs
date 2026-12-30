import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createIsolatedPgliteEngine } from './pglite-isolated.mjs';

// All paths are freshly generated test directories, never application books.
test('persistent PGlite retains acknowledged commits and rolls back an interrupted transaction', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'psql-persistent-'));
  const dataDir = path.join(root, 'data');
  let engine;
  let restored;
  try {
    engine = await createIsolatedPgliteEngine({ dataDir, operationTimeoutMs: 5000 });
    await engine.exec('create table recovery_ledger(id integer primary key, amount numeric(30,9) not null)');
    const acknowledged = [];
    for (let id = 1; id <= 10; id++) {
      const amount = `${id}.123456789`;
      await engine.transaction(s => s.query('insert into recovery_ledger values($1,$2)', [id, amount]));
      acknowledged.push({ id, amount });
    }
    // Independent acknowledgement ledger is durably recorded outside the worker.
    const ledger = await fs.open(path.join(root, 'acknowledged.json'), 'wx', 0o600);
    try { await ledger.writeFile(JSON.stringify(acknowledged)); await ledger.sync(); }
    finally { await ledger.close(); }
    assert.ok((await fs.readdir(dataDir)).length > 0, 'Must use actual files, not an in-memory database');
    const abort = new AbortController();
    const session = await engine.openSession({ signal: abort.signal });
    await session.begin();
    await session.query('insert into recovery_ledger values(99,999.123456789)');
    const interrupted = session.query('select pg_sleep(30)');
    const rejected = assert.rejects(interrupted, { code: 'OPERATION_OUTCOME_UNKNOWN' });
    const timer = setTimeout(() => abort.abort(), 100);
    try { await rejected; } finally { clearTimeout(timer); }
    await assert.rejects(session.close(), { code: 'WORKER_STOPPED' });
    await assert.rejects(engine.query('select 1'), { code: 'ENGINE_CLOSED' });
    await engine.close();

    // Reopening is an explicit test recovery step, never automatic fallback.
    restored = await createIsolatedPgliteEngine({ dataDir });
    const rows = (await restored.query('select id,amount from recovery_ledger order by id')).rows;
    assert.deepEqual(rows, JSON.parse(await fs.readFile(path.join(root, 'acknowledged.json'), 'utf8')));
    assert.equal(rows.some(row => row.id === 99), false);
    await restored.transaction(s => s.query('insert into recovery_ledger values(11,11.123456789)'));
    assert.equal((await restored.query('select count(*)::int n from recovery_ledger')).rows[0].n, 11);
  } finally {
    await restored?.close(); await engine?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('persistent PGlite clean close and explicit reopen preserve exact data', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'psql-reopen-'));
  const dataDir = path.join(root, 'data');
  let engine;
  try {
    engine = await createIsolatedPgliteEngine({ dataDir });
    await engine.exec("create table exact_data(n numeric, i bigint, label text); insert into exact_data values(12345678901234567890.123456789,9223372036854775807,'دفتر लेखा')");
    await engine.close();
    engine = await createIsolatedPgliteEngine({ dataDir });
    assert.deepEqual((await engine.query('select * from exact_data')).rows, [{ n: '12345678901234567890.123456789', i: '9223372036854775807', label: 'دفتر लेखा' }]);
  } finally { await engine?.close(); await fs.rm(root, { recursive: true, force: true }); }
});
