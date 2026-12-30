import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPgliteEngine } from './pglite-engine.mjs';
import { createNativeEngine } from './native-engine.mjs';
import { sessionEngine } from './session-engine.mjs';
import { createIsolatedPgliteEngine } from './pglite-isolated.mjs';

import { appConnection } from './native-test-env.mjs';

const factories = [
  ['pglite', options => createPgliteEngine(options)],
  ['native', options => createNativeEngine({ ...options, connection: appConnection() })],
  ['pglite_isolated', options => createIsolatedPgliteEngine(options)],
];
for (const [kind, create] of factories) {
  test(`${kind}: shared engine contract`, { skip: kind === 'native' && !process.env.PSQL_TEST_SOCKET }, async t => {
    const engine = await create({ acquireTimeoutMs: 80, statementTimeoutMs: 1000 });
    const table = `phase1_${kind}_${process.pid}`;
    t.after(async () => { try { await engine.exec(`drop table if exists ${table}`); } finally { await engine.close(); } });
    await engine.exec(`create table ${table}(id integer primary key, amount numeric(30,9) not null)`);
    await t.test('exact numeric, int8, dates, microseconds, bytea, arrays and json', async () => {
      const r = await engine.query("select 12345678901234567890.123456789::numeric n, 9223372036854775807::int8 i, '2026-10-28'::date d, '2026-10-28 12:34:56.123456+00'::timestamptz z, decode('00ff','hex') b, array[1,null,3] a, '{\"a\":1}'::jsonb j");
      assert.equal(r.rows[0].n, '12345678901234567890.123456789');
      assert.equal(r.rows[0].i, '9223372036854775807');
      assert.equal(r.rows[0].d, '2026-10-28');
      assert.equal(r.rows[0].z, '2026-10-28 12:34:56.123456+00');
      assert.deepEqual(r.rows[0].b, new Uint8Array([0, 255]));
      assert.deepEqual(r.rows[0].a, [1, null, 3]);
      assert.deepEqual(r.rows[0].j, { a: 1 });
      assert.equal(r.fields[0].dataTypeID, 1700);
    });
    await t.test('bound parameters and UTF-8 survive round trip', async () => {
      const text = "دفتر लेखा ' ; drop table x; --";
      assert.equal((await engine.query('select $1::text x', [text])).rows[0].x, text);
    });
    await t.test('transaction commits and preserves exact money', async () => {
      await engine.transaction(s => s.query(`insert into ${table} values(1,$1)`, ['100.123456789']));
      assert.equal((await engine.query(`select amount from ${table} where id=1`)).rows[0].amount, '100.123456789');
    });
    await t.test('failed transaction rolls back all writes with SQLSTATE', async () => {
      await assert.rejects(engine.transaction(async s => {
        await s.query(`insert into ${table} values(2,20)`);
        await s.query(`insert into ${table} values(1,30)`);
      }), { code: '23505' });
      assert.equal((await engine.query(`select count(*)::int n from ${table} where id=2`)).rows[0].n, 0);
    });
    await t.test('caught SQL error cannot become a successful commit', async () => {
      const s = await engine.openSession();
      try {
        await s.begin();
        await assert.rejects(s.query(`insert into ${table} values(1,99)`), { code: '23505' });
        await assert.rejects(s.commit(), { code: '25P02' });
      } finally { await s.close(); }
    });
    await t.test('same client through BEGIN and savepoint rollback', async () => {
      await engine.transaction(async s => {
        const pid = (await s.query('select pg_backend_pid() p')).rows[0].p;
        await s.exec(`savepoint one; insert into ${table} values(3,30); rollback to one; release one`);
        assert.equal((await s.query('select pg_backend_pid() p')).rows[0].p, pid);
        assert.equal((await s.query(`select count(*)::int n from ${table} where id=3`)).rows[0].n, 0);
      });
    });
    await t.test('session close rolls back abandoned writes and resets settings', async () => {
      const s = await engine.openSession();
      await s.begin(); await s.query(`insert into ${table} values(4,40)`);
      await s.query("set timezone='Asia/Dubai'");
      await s.close(); await s.close();
      assert.equal((await engine.query(`select count(*)::int n from ${table} where id=4`)).rows[0].n, 0);
      assert.equal((await engine.query('show timezone')).rows[0].TimeZone, 'UTC');
      await assert.rejects(s.query('select 1'), { code: 'SESSION_CLOSED' });
    });
    await t.test('aborted queued request cannot acquire or execute', async () => {
      const s = await engine.openSession();
      const a = new AbortController();
      const pending = engine.openSession({ signal: a.signal });
      a.abort(); await assert.rejects(pending, { code: 'ABORT_ERR' });
      await s.close();
      assert.equal((await engine.query('select 1 as n')).rows[0].n, 1);
    });
    await t.test('bounded acquire timeout and serialized session isolation', async () => {
      const s = await engine.openSession();
      await s.begin(); await s.query(`insert into ${table} values(5,50)`);
      await assert.rejects(engine.openSession(), { code: 'ACQUIRE_TIMEOUT' });
      await s.close();
      assert.equal((await engine.query(`select count(*)::int n from ${table} where id=5`)).rows[0].n, 0);
    });
    await t.test('AbortSignal on idle transaction drains and rolls back', async () => {
      const a = new AbortController(); const s = await engine.openSession({ signal: a.signal });
      await s.begin(); await s.query(`insert into ${table} values(6,60)`); a.abort(); await s.close();
      assert.equal((await engine.query(`select count(*)::int n from ${table} where id=6`)).rows[0].n, 0);
    });
    await t.test('syntax errors retain SQLSTATE and engine stays usable', async () => {
      await assert.rejects(engine.query('select )'), { code: '42601' });
      assert.equal((await engine.query('select 2 n')).rows[0].n, 2);
    });
    await t.test('required server-timeout is enforced or refused before SQL', async () => {
      if (engine.capabilities.serverStatementTimeout) {
        await assert.rejects(engine.query('select pg_sleep(2)', [], { requireServerTimeout: true }), { code: '57014' });
      } else {
        await assert.rejects(engine.query(`insert into ${table} values(99,99)`, [], { requireServerTimeout: true }), { code: 'UNSUPPORTED_CAPABILITY' });
        assert.equal((await engine.query(`select count(*)::int n from ${table} where id=99`)).rows[0].n, 0);
      }
      assert.equal((await engine.query('select 7 n')).rows[0].n, 7);
    });
    await t.test('50,000 rows and 10 MiB text are not truncated', async () => {
      const r = await engine.query('select generate_series(1,50000) n');
      assert.equal(r.rows.length, 50000); assert.equal(r.rows.at(-1).n, 50000);
      const big = await engine.query("select repeat('x',10485760) text");
      assert.equal(big.rows[0].text.length, 10485760);
    });
    await t.test('engine close drains a live transaction and refuses queued work', async () => {
      const isolated = await create({ acquireTimeoutMs: 500 });
      const s = await isolated.openSession();
      await s.begin();
      const pending = isolated.openSession();
      const rejected = assert.rejects(pending, { code: 'ENGINE_CLOSED' });
      await isolated.close(); await rejected; await isolated.close();
      await assert.rejects(isolated.query('select 1'), { code: 'ENGINE_CLOSED' });
    });
    await t.test('queue capacity rejects excess work without leaking the lease', async () => {
      const isolated = await create({ maxPending: 0 });
      const s = await isolated.openSession();
      try { await assert.rejects(isolated.openSession(), { code: 'QUEUE_FULL' }); }
      finally { await s.close(); await isolated.close(); }
    });
  });
}

test('lost COMMIT acknowledgement is explicit and never retried', async () => {
  let commits = 0;
  const engine = sessionEngine('fault-test', {
    async acquire() { return {
      async query(text) { if (text === 'COMMIT') { commits++; throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }); } return { rows: [] }; },
      async reset() {},
    }; },
    async close() {},
  });
  try { await assert.rejects(engine.transaction(async () => {}), { code: 'COMMIT_OUTCOME_UNKNOWN' }); assert.equal(commits, 1); }
  finally { await engine.close(); }
});

test('in-flight abandonment reports uncertainty and drains before client reuse', async () => {
  let complete;
  let began;
  const started = new Promise(resolve => { began = resolve; });
  let resets = 0;
  const engine = sessionEngine('fault-test', {
    async acquire() { return {
      query() { began(); return new Promise(resolve => { complete = resolve; }); },
      async reset() { resets++; },
    }; },
    async close() {},
  });
  const abort = new AbortController();
  const pending = engine.query('test', [], { signal: abort.signal });
  const rejection = assert.rejects(pending, { code: 'OUTCOME_UNKNOWN' });
  await started; abort.abort(); assert.equal(resets, 0);
  complete({ rows: [] }); await rejection;
  assert.equal(resets, 1); await engine.close();
});

test('cleanup failure cannot hide an uncertain commit outcome', async () => {
  const engine = sessionEngine('fault-test', {
    async acquire() { return {
      async query(text) {
        if (text === 'COMMIT') throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
        return { rows: [] };
      },
      async reset() { throw new Error('cleanup failed'); },
    }; },
    async close() {},
  });
  try {
    await assert.rejects(engine.transaction(async () => {}), { code: 'COMMIT_OUTCOME_UNKNOWN' });
    await assert.rejects(engine.query('select 1'), { code: 'ENGINE_CLOSED' });
  } finally { await engine.close(); }
});

test('isolated PGlite deadline interrupts a long query and refuses all reuse', async () => {
  const engine = await createIsolatedPgliteEngine({ operationTimeoutMs: 100 });
  try {
    assert.equal(engine.capabilities.operationDeadline, true);
    await assert.rejects(engine.query('select pg_sleep(30)'), { code: 'OPERATION_OUTCOME_UNKNOWN' });
    await assert.rejects(engine.query('select 1'), { code: 'ENGINE_CLOSED' });
  } finally { await engine.close(); }
});

test('isolated PGlite AbortSignal stops the worker without an empty-db fallback', async () => {
  const engine = await createIsolatedPgliteEngine();
  const abort = new AbortController();
  try {
    await engine.exec('create table before_abort(id integer); insert into before_abort values(1)');
    const pending = engine.query('select pg_sleep(30)', [], { signal: abort.signal });
    const rejection = assert.rejects(pending, { code: 'OPERATION_OUTCOME_UNKNOWN' });
    const timer = setTimeout(() => abort.abort(), 100);
    try { await rejection; } finally { clearTimeout(timer); }
    await assert.rejects(engine.query('select * from before_abort'), { code: 'ENGINE_CLOSED' });
  } finally { await engine.close(); }
});
