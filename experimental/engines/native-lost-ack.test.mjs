import assert from 'node:assert/strict';
import { test } from 'node:test';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import pg from 'pg';
import { createNativeEngine } from './native-engine.mjs';
import { adminConnection } from './native-test-env.mjs';

test('real native COMMIT survives a dropped wire acknowledgement without automatic retry', {
  skip: !process.env.PSQL_TEST_SOCKET,
}, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'psql-ack-'));
  // Superuser over the private socket: the proxy needs a Unix socket upstream. The
  // restricted-role run is covered by contract/phase1b tests (native-roles).
  const connection = adminConnection('postgres');
  const admin = new pg.Client(connection);
  const table = `lost_ack_${process.pid}`;
  const sockets = new Set();
  let dropped = 0;
  let engine;
  const proxy = net.createServer(client => {
    const upstream = net.connect(path.join(connection.host, `.s.PGSQL.${connection.port}`));
    sockets.add(client); sockets.add(upstream);
    client.on('error', () => {}); upstream.on('error', () => client.destroy());
    client.on('close', () => { sockets.delete(client); upstream.destroy(); });
    upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
    client.pipe(upstream);
    let buffered = Buffer.alloc(0);
    upstream.on('data', data => {
      buffered = Buffer.concat([buffered, data]);
      while (buffered.length >= 5) {
        const length = buffered.readInt32BE(1) + 1;
        if (buffered.length < length) return;
        const frame = buffered.subarray(0, length);
        buffered = buffered.subarray(length);
        if (frame[0] === 67 && frame.subarray(5).toString() === 'COMMIT\0') {
          dropped++; client.destroy(); upstream.destroy(); return;
        }
        client.write(frame);
      }
    });
  });
  try {
    await admin.connect();
    await admin.query(`create table ${table}(id integer primary key, amount numeric(30,9), request_key text unique)`);
    await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(path.join(directory, `.s.PGSQL.${connection.port}`), resolve);
    });
    engine = createNativeEngine({ connection: { ...connection, host: directory } });
    await assert.rejects(engine.transaction(s => s.query(`insert into ${table} values(1,123.123456789,'req-1')`)), { code: 'COMMIT_OUTCOME_UNKNOWN' });
    assert.equal(dropped, 1);
    const rows = (await admin.query(`select id,amount::text from ${table}`)).rows;
    assert.deepEqual(rows, [{ id: 1, amount: '123.123456789' }]);
    // Phase 1b native-commit-unknown: reconcile by request key instead of blind retry.
    // (The save_requests table itself is Phase 2b, Plan v3 section 7.)
    const found = (await admin.query(`select count(*)::int n from ${table} where request_key=$1`, ['req-1'])).rows[0].n;
    assert.equal(found, 1, 'reconcile finds the committed request, so the caller reports "already saved"');
    await assert.rejects(admin.query(`insert into ${table} values(2,123.123456789,'req-1')`), { code: '23505' }, 'a blind retry with the same key cannot duplicate');
    assert.equal((await admin.query(`select count(*)::int n from ${table}`)).rows[0].n, 1);
  } finally {
    await engine?.close();
    for (const socket of sockets) socket.destroy();
    if (proxy.listening) await new Promise(resolve => proxy.close(resolve));
    try { await admin.query(`drop table if exists ${table}`); } finally { await admin.end(); }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
