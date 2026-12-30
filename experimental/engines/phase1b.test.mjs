// Phase 1b (Plan v3 section 6, phase table row 1b): real cancel, pool, COMMIT
// outcome-unknown, failed-reset poisoning, driver type parity, restricted SCRAM role.
// Test names follow Plan v3 section 16. Native tests need the disposable cluster from
// tools/test-native-engines.py; synthetic data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { createPgliteEngine } from './pglite-engine.mjs';
import { createIsolatedPgliteEngine } from './pglite-isolated.mjs';
import { createNativeEngine } from './native-engine.mjs';
import { sessionEngine } from './session-engine.mjs';
import { adminConnection, appConnection, appRoleAvailable, nativeAvailable } from './native-test-env.mjs';

const noNative = !nativeAvailable;
const native = (options = {}) => createNativeEngine({ acquireTimeoutMs: 2000, statementTimeoutMs: 10000, ...options, connection: appConnection() });
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tag = `p1b_${process.pid}`;

// ---------- engine-level (fake driver) tests: run everywhere ----------

function fakeDriver({ commitError, resetError, serverStatementTimeout = true, log = [] } = {}) {
  return {
    serverStatementTimeout,
    closes: 0,
    async acquire() { return {
      async query(text) {
        log.push(text);
        if (text === 'COMMIT' && commitError) throw commitError;
        return { rows: [], command: text.split(' ')[0] };
      },
      async reset() { if (resetError) throw resetError; },
    }; },
    async close() { this.closes++; },
  };
}

test('native-commit-unknown (unit): 57014 / XX000 / 53100 during COMMIT are COMMIT_OUTCOME_UNKNOWN', async () => {
  for (const code of ['57014', 'XX000', '53100', '40001', '08006', 'ECONNRESET']) {
    const log = [];
    const engine = sessionEngine('fault', fakeDriver({ commitError: Object.assign(new Error('commit failed'), { code }), log }));
    try {
      const error = await engine.transaction(async () => {}).then(() => null, e => e);
      assert.equal(error?.code, 'COMMIT_OUTCOME_UNKNOWN', code);
      assert.equal(error.sqlstate, code);
      assert.equal(error.cause.code, code, 'original SQLSTATE kept as cause');
      assert.deepEqual(log.filter(x => x === 'COMMIT'), ['COMMIT'], 'COMMIT is never retried');
    } finally { await engine.close(); }
  }
});

test('native-commit-unknown (unit): statement timeout is lifted right before COMMIT only on server-timeout engines', async () => {
  const log = [];
  const engine = sessionEngine('fault', fakeDriver({ log }));
  await engine.transaction(async s => { await s.query('select 1'); });
  assert.deepEqual(log, ['BEGIN', 'select 1', 'SET LOCAL statement_timeout = 0', 'COMMIT']);
  await engine.close();
  const plain = [];
  const pglite = sessionEngine('fault', fakeDriver({ log: plain, serverStatementTimeout: false }));
  await pglite.transaction(async () => {});
  assert.deepEqual(plain, ['BEGIN', 'COMMIT'], 'PGlite path unchanged');
  await pglite.close();
});

test('native-commit-unknown (unit): abort before COMMIT is sent is a definite ABORT_ERR, not unknown', async () => {
  const engine = sessionEngine('fault', fakeDriver({ serverStatementTimeout: false }));
  const abort = new AbortController();
  const s = await engine.openSession({ signal: abort.signal });
  await s.begin();
  abort.abort();
  await assert.rejects(s.commit(), e => e.code === 'ABORT_ERR' || e.code === 'SESSION_CLOSED');
  await s.close(); await engine.close();
});

test('native-reset-poison (unit): failed reset keeps the cause, rejects waiters, closes the driver, reports health', async () => {
  const driver = fakeDriver({ resetError: new Error('reset exploded') });
  const engine = sessionEngine('fault', driver, { acquireTimeoutMs: 2000 });
  assert.equal(engine.health().ok, true);
  const s = await engine.openSession();
  const queued = engine.openSession();
  const queuedFailure = queued.then(() => null, e => e);
  await assert.rejects(s.close(), /reset exploded/);
  const waiterError = await queuedFailure;
  assert.equal(waiterError.code, 'ENGINE_CLOSED');
  assert.match(waiterError.message, /Books engine stopped: reset exploded/);
  assert.equal(waiterError.cause.message, 'reset exploded');
  const health = engine.health();
  assert.equal(health.ok, false); assert.equal(health.state, 'stopped');
  assert.equal(health.error, 'Books engine stopped: reset exploded');
  await assert.rejects(engine.query('select 1'), e => e.code === 'ENGINE_CLOSED' && e.cause?.message === 'reset exploded');
  await engine.close();
  assert.equal(driver.closes, 1, 'driver closed exactly once, not leaked');
});

test('native-pool-fairness (unit): reads run in parallel, writes stay serialized, queued writer does not block readers', async () => {
  let running = 0; let peak = 0; let writers = 0; let peakWriters = 0;
  const gates = [];
  const engine = sessionEngine('fault', {
    async acquire({ readOnly }) { return {
      async query() {
        running++; peak = Math.max(peak, running);
        if (!readOnly) { writers++; peakWriters = Math.max(peakWriters, writers); }
        const gate = deferred(); gates.push(gate); await gate.promise;
        running--; if (!readOnly) writers--;
        return { rows: [] };
      },
      async reset() {},
    }; },
    async close() {},
  }, { maxSessions: 4, acquireTimeoutMs: 2000 });
  const work = [engine.query('w1'), engine.query('w2'), engine.query('r1', [], { readOnly: true }), engine.query('r2', [], { readOnly: true })];
  while (gates.length < 3) await new Promise(r => setImmediate(r));
  assert.equal(running, 3, 'one writer + two readers run; second writer waits');
  while (gates.length < 4 || running) { const g = gates.find(x => !x.done); if (g) { g.done = true; g.resolve(); } await new Promise(r => setImmediate(r)); }
  await Promise.all(work);
  assert.equal(peakWriters, 1); assert.equal(peak, 3);
  await engine.close();
});

// ---------- driver-type-parity ----------

const typeSql = `select interval '1 year 2 mons 3 days 04:05:06.789' iv,
  array[1,2,9223372036854775807]::int8[] i8a, array[1.10,null,3.000000001]::numeric[] na,
  array['2026-10-30','2027-01-01']::date[] da, array['2026-10-30 12:34:56.123456']::timestamp[] tsa,
  array['2026-10-30 12:34:56.123456+00']::timestamptz[] tza, array[interval '1 day']::interval[] iva, array[1.5]::money[] ma, array[time '01:02:03'] ta,
  time '12:34:56.123456' t, timetz '12:34:56.123456+04' ttz, 12.34::money m,
  12345678901234567890.123456789::numeric n, 9223372036854775807::int8 i, date '2026-10-30' d,
  timestamp '2026-10-30 12:34:56.123456' ts, timestamptz '2026-10-30 12:34:56.123456+00' tz,
  array[1,null,3] ia, '{"a":[1,2]}'::jsonb j, true b`;
const expectedTypes = {
  iv: '1 year 2 mons 3 days 04:05:06.789', i8a: ['1', '2', '9223372036854775807'], na: ['1.10', null, '3.000000001'],
  da: ['2026-10-30', '2027-01-01'], tsa: ['2026-10-30 12:34:56.123456'], tza: ['2026-10-30 12:34:56.123456+00'],
  iva: ['1 day'], ma: ['$1.50'], ta: ['01:02:03'], t: '12:34:56.123456', ttz: '12:34:56.123456+04', m: '$12.34',
  n: '12345678901234567890.123456789', i: '9223372036854775807', d: '2026-10-30',
  ts: '2026-10-30 12:34:56.123456', tz: '2026-10-30 12:34:56.123456+00', ia: [1, null, 3], j: { a: [1, 2] }, b: true,
};
async function typedRow(engine) { try { const r = await engine.query(typeSql); return { row: r.rows[0], oids: r.fields.map(f => f.dataTypeID) }; } finally { await engine.close(); } }

test('driver-type-parity: PGlite returns the agreed raw shapes (no SQL casts)', async () => {
  const pglite = await typedRow(await createPgliteEngine());
  assert.deepEqual(pglite.row, expectedTypes);
  const isolated = await typedRow(await createIsolatedPgliteEngine());
  assert.deepEqual(isolated.row, pglite.row, 'isolated worker matches in-process PGlite');
});

test('driver-type-parity: native and PGlite raw typed SELECT are deep-equal', { skip: noNative }, async () => {
  const pglite = await typedRow(await createPgliteEngine());
  const nat = await typedRow(native());
  assert.deepEqual(nat.row, pglite.row);
  assert.deepEqual(nat.oids, pglite.oids, 'same type OIDs reported');
  assert.deepEqual(nat.row, expectedTypes);
});

// ---------- native-only ----------

async function backendActive(admin, pid) {
  return (await admin.query("select count(*)::int n from pg_stat_activity where pid=$1 and state='active'", [pid])).rows[0].n;
}

test('native-cancel: abandoned pg_sleep(30) is cancelled server-side and others proceed within 1 s', { skip: noNative, timeout: 20000 }, async () => {
  const engine = native({ statementTimeoutMs: 60000 });
  const admin = new pg.Client(adminConnection()); await admin.connect();
  try {
    assert.equal(engine.capabilities.realCancel, true);
    const abort = new AbortController();
    const s = await engine.openSession({ signal: abort.signal });
    const pid = (await s.query('select pg_backend_pid() p')).rows[0].p;
    const sleeping = s.query('select pg_sleep(30)').then(() => null, e => e);
    for (let i = 0; i < 50 && !(await backendActive(admin, pid)); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(await backendActive(admin, pid), 1, 'sleep is running on the server');
    const started = Date.now();
    abort.abort();
    // Another write session (needs the single write lease) must get through promptly.
    const other = await engine.query('select 42 n');
    const elapsed = Date.now() - started;
    assert.equal(other.rows[0].n, 42);
    assert.ok(elapsed < 1000, `other session waited ${elapsed} ms`);
    const err = await sleeping;
    assert.ok(['OUTCOME_UNKNOWN', '57014', 'ABORT_ERR'].includes(err?.code), String(err?.code));
    assert.equal(await backendActive(admin, pid), 0, 'server backend no longer running the sleep');
  } finally { await admin.end(); await engine.close(); }
});

test('native-cancel: abandoned open transaction is rolled back and the client is not reused', { skip: noNative }, async () => {
  const engine = native();
  const table = `${tag}_cancel`;
  await engine.exec(`create table ${table}(id int primary key)`);
  try {
    const abort = new AbortController();
    const s = await engine.openSession({ signal: abort.signal });
    await s.begin(); await s.query(`insert into ${table} values(1)`);
    const pending = s.query(`select pg_sleep(30), (select count(*) from ${table})`).then(() => null, e => e);
    await new Promise(r => setTimeout(r, 100));
    abort.abort();
    assert.ok((await pending)?.code);
    await s.close();
    assert.equal((await engine.query(`select count(*)::int n from ${table}`)).rows[0].n, 0);
  } finally { await engine.exec(`drop table if exists ${table}`); await engine.close(); }
});

test('native-commit-unknown: slow deferred trigger at COMMIT is not cut by a tiny statement_timeout', { skip: noNative }, async () => {
  const engine = native({ statementTimeoutMs: 200 });
  const table = `${tag}_slowcommit`;
  try {
    await engine.exec(`create table ${table}(id int primary key, request_key text unique);
      create function ${table}_slow() returns trigger language plpgsql as $$ begin perform pg_sleep(0.6); return null; end $$;
      create constraint trigger ${table}_t after insert on ${table} deferrable initially deferred for each row execute function ${table}_slow();`);
    await engine.transaction(s => s.query(`insert into ${table} values(1,'req-a')`));
    assert.equal((await engine.query(`select count(*)::int n from ${table}`)).rows[0].n, 1);
    // Outside COMMIT the same timeout still applies.
    await assert.rejects(engine.query('select pg_sleep(0.6)'), { code: '57014' });
  } finally { await engine.exec(`drop table if exists ${table}; drop function if exists ${table}_slow()`); await engine.close(); }
});

test('native-commit-unknown: error raised during COMMIT is outcome-unknown; reconcile by key prevents duplicates', { skip: noNative }, async () => {
  const engine = native();
  const table = `${tag}_failcommit`;
  try {
    await engine.exec(`create table ${table}(id int primary key, request_key text unique);
      create function ${table}_fail() returns trigger language plpgsql as $$ begin raise exception 'disk trouble' using errcode = 'XX000'; end $$;
      create constraint trigger ${table}_t after insert on ${table} deferrable initially deferred for each row when (new.id = 13) execute function ${table}_fail();`);
    const err = await engine.transaction(s => s.query(`insert into ${table} values(13,'req-13')`)).then(() => null, e => e);
    assert.equal(err?.code, 'COMMIT_OUTCOME_UNKNOWN');
    assert.equal(err.sqlstate, 'XX000');
    // Caller reconciles with its request key before any retry (Plan v3 section 7).
    const found = (await engine.query(`select count(*)::int n from ${table} where request_key=$1`, ['req-13'])).rows[0].n;
    assert.equal(found, 0, 'not committed, so a retry is safe');
    await engine.transaction(s => s.query(`insert into ${table} values(14,'req-13')`));
    await assert.rejects(engine.transaction(s => s.query(`insert into ${table} values(15,'req-13')`)), { code: '23505' });
    assert.equal((await engine.query(`select count(*)::int n from ${table}`)).rows[0].n, 1, 'exactly one voucher for the key');
    assert.equal(engine.health().ok, true);
  } finally { await engine.exec(`drop table if exists ${table}; drop function if exists ${table}_fail()`); await engine.close(); }
});

test('native-reset-poison: backend killed mid-transaction discards the client and the pool stays healthy', { skip: noNative }, async () => {
  const engine = native();
  const admin = new pg.Client(adminConnection()); await admin.connect();
  try {
    const s = await engine.openSession();
    await s.begin();
    const pid = (await s.query('select pg_backend_pid() p')).rows[0].p;
    await admin.query('select pg_terminate_backend($1)', [pid]);
    await assert.rejects(s.query('select 1'));
    await s.close();
    assert.equal(engine.health().ok, true);
    const next = (await engine.query('select pg_backend_pid() p')).rows[0].p;
    assert.notEqual(next, pid, 'dead client was not handed out again');
  } finally { await admin.end(); await engine.close(); }
});

test('native-pool-fairness: 1 stuck reader + 10 writers + 20 readers finish without ACQUIRE_TIMEOUT', { skip: noNative, timeout: 30000 }, async () => {
  const engine = native({ acquireTimeoutMs: 3000, maxPending: 64 });
  const table = `${tag}_fair`;
  await engine.exec(`create table ${table}(id int primary key, at timestamptz default clock_timestamp())`);
  try {
    assert.equal(engine.capabilities.maxSessions, 8);
    const stuck = engine.query('select pg_sleep(5)', [], { readOnly: true });
    await new Promise(r => setTimeout(r, 100));
    const started = Date.now();
    const writers = Array.from({ length: 10 }, (_, i) => engine.transaction(async s => {
      await s.query(`insert into ${table}(id) values($1)`, [i]);
      await s.query('select pg_sleep(0.05)');
    }));
    const readers = Array.from({ length: 20 }, () => engine.query(`select count(*)::int n from ${table}`, [], { readOnly: true }));
    const results = await Promise.allSettled([...writers, ...readers]);
    const failures = results.filter(r => r.status === 'rejected').map(r => r.reason.code);
    assert.deepEqual(failures, []);
    assert.ok(Date.now() - started < 3000, 'did not wait for the stuck reader');
    assert.equal((await engine.query(`select count(*)::int n from ${table}`)).rows[0].n, 10);
    await assert.rejects(engine.query(`insert into ${table}(id) values(99)`, [], { readOnly: true }), { code: '25006' }, 'read sessions are server-enforced read-only');
    await stuck;
  } finally { await engine.exec(`drop table if exists ${table}`); await engine.close(); }
});

test('native-roles: restricted SCRAM login over loopback cannot escape its company', { skip: !appRoleAvailable }, async () => {
  const app = appConnection();
  assert.equal(app.host, '127.0.0.1');
  const engine = native();
  try {
    const who = (await engine.query("select current_user u, (select rolsuper from pg_roles where rolname=current_user) su, host(inet_server_addr()) addr")).rows[0];
    assert.equal(who.u, 'sjmr_app'); assert.equal(who.su, false); assert.equal(who.addr, '127.0.0.1');
    for (const [sql, code] of [
      ["copy (select 1) to program 'id'", '42501'],
      ['create extension file_fdw', '42501'],
      ["alter system set fsync = off", '42501'],
      ["select pg_read_file('postgresql.conf')", '42501'],
      ['create role intruder', '42501'],
      ['create database intruder', '42501'],
      ["set session authorization postgres", '42501'],
    ]) await assert.rejects(engine.query(sql), e => e.code === code, sql);
    const other = new pg.Client({ ...app, database: 'sjmr_c_other' });
    await assert.rejects(other.connect(), e => ['28000', '42501'].includes(e.code), 'other company database refused');
    const wrongPassword = new pg.Client({ ...app, password: 'wrong' });
    await assert.rejects(wrongPassword.connect(), e => e.code === '28P01');
    const superTcp = new pg.Client({ ...app, user: 'postgres', database: 'postgres' });
    await assert.rejects(superTcp.connect(), e => e.code === '28000', 'superuser refused over TCP');
  } finally { await engine.close(); }
});
