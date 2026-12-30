import pg from 'pg';
import { engineError, exactTextOids, sessionEngine, textArrayOids } from './session-engine.mjs';

// Phase 1b: a small pool (default 8). Writes stay serialized by sessionEngine (one
// write lease at a time per company engine); read-only sessions use other clients in
// parallel. Each lease owns one pg client from BEGIN to COMMIT and cleanup.
export function createNativeEngine({ connection, statementTimeoutMs = 5000, acquireTimeoutMs = 5000, maxPending = 32, maxSessions = 8, cancelGraceMs = 2000 }) {
  if (!Number.isSafeInteger(statementTimeoutMs) || statementTimeoutMs <= 0) throw new RangeError('A positive native statement timeout is required');
  if (!Number.isSafeInteger(cancelGraceMs) || cancelGraceMs <= 0) throw new RangeError('A positive cancel grace period is required');
  const types = new pg.TypeOverrides();
  for (const oid of exactTextOids) types.setTypeParser(oid, x => x);
  for (const oid of textArrayOids) types.setTypeParser(oid, x => pg.types.arrayParser.create(x, e => e).parse());
  const pool = new pg.Pool({ ...connection, types, max: maxSessions, connectionTimeoutMillis: acquireTimeoutMs, statement_timeout: statementTimeoutMs });
  // Idle socket failures are discarded by pg; do not leak credentials via logs.
  pool.on('error', () => {});

  // Runs one admin statement on a separate short-lived connection (never a pool
  // client, so a full pool cannot block the cancel itself).
  async function sideChannel(text, params) {
    const side = new pg.Client({ ...connection, connectionTimeoutMillis: Math.min(acquireTimeoutMs, cancelGraceMs), statement_timeout: cancelGraceMs });
    side.on('error', () => {});
    try { await side.connect(); return (await side.query(text, params)).rows[0]; }
    finally { await side.end().catch(() => {}); }
  }

  return sessionEngine('native', {
    serverStatementTimeout: true,
    realCancel: true,
    async acquire({ readOnly = false } = {}) {
      const client = await pool.connect();
      let failed = false;
      let inFlight = null;
      const onError = () => { failed = true; };
      client.on('error', onError);
      // set_config(..., false) is session-level; DISCARD ALL in reset() clears it, so it
      // MUST be re-applied on every acquire (review LOW item; covered by the contract test).
      try { await client.query("select set_config('TimeZone','UTC',false), set_config('DateStyle','ISO, YMD',false), set_config('statement_timeout',$1,false), set_config('default_transaction_read_only',$2,false)", [String(statementTimeoutMs), readOnly ? 'on' : 'off']); }
      catch (err) { client.removeListener('error', onError); client.release(true); throw err; }
      const backendPid = client.processID;
      const track = promise => { inFlight = promise; const clear = () => { if (inFlight === promise) inFlight = null; }; promise.then(clear, clear); return promise; };
      return {
        backendPid,
        query: (text, params) => track(client.query(text, params)),
        async exec(text) { const rows = await track(client.query(text)); return Array.isArray(rows) ? rows : [rows]; },
        // Plan v3 6.1: real cancel from a separate connection; escalate to terminate
        // after the grace period. The client is never reused after a cancel.
        async cancel() {
          failed = true;
          const pending = inFlight;
          if (!pending || !backendPid) return;
          const settled = pending.then(() => true, () => true);
          const wait = ms => new Promise(resolve => { const t = setTimeout(() => resolve(false), ms); t.unref?.(); });
          try { await sideChannel('select pg_cancel_backend($1) ok', [backendPid]); } catch { /* escalate below */ }
          if (await Promise.race([settled, wait(cancelGraceMs)])) return;
          try { await sideChannel('select pg_terminate_backend($1) ok', [backendPid]); } catch { /* destroy below */ }
          if (await Promise.race([settled, wait(cancelGraceMs)])) return;
          // Last resort: drop the socket so the session's tail settles; pg rejects the query.
          client.connection?.stream?.destroy(engineError('CANCEL_FAILED', 'Native backend did not stop after cancel and terminate'));
        },
        async reset() {
          try { if (!failed) { await client.query('ROLLBACK'); await client.query('DISCARD ALL'); } }
          catch { failed = true; }
          finally { client.removeListener('error', onError); client.release(failed); }
        },
      };
    },
    close: () => pool.end(),
  }, { acquireTimeoutMs, maxPending, maxSessions });
}
