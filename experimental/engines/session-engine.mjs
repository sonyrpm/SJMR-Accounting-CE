// Phase 1 scaffolding. No production module imports this file.
// Phase 1b (Plan v3 6.5): every type whose JS shape differs between node-postgres and
// PGlite is returned in the same shape on both engines. Scalars: PostgreSQL's own
// text form for int8, numeric, date, timestamp, timestamptz, time (1083), timetz
// (1266), interval (1186) and money (790). Arrays of those (int8[] 1016, numeric[]
// 1231, date[] 1182, timestamp[] 1115, timestamptz[] 1185, interval[] 1187, time[]
// 1183, timetz[] 1270, money[] 791) become JS arrays of those text elements, which is
// what PGlite produces when its element parsers return text.
export const exactTextOids = [20, 1700, 1082, 1114, 1184, 1083, 1266, 1186, 790];
export const textArrayOids = [1016, 1231, 1182, 1115, 1185, 1187, 1183, 1270, 791];
export function engineError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}
const aborted = () => engineError('ABORT_ERR', 'Database request was abandoned');
function value(v) {
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (Array.isArray(v)) return v.map(value);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)]));
  return v;
}
function result(r) {
  if (Array.isArray(r)) throw engineError('MULTI_QUERY', 'Use exec for multiple SQL statements');
  return { rows: (r.rows || []).map(value), fields: (r.fields || []).map(f => ({ name: f.name, dataTypeID: f.dataTypeID })), command: r.command || '', affectedRows: /^(INSERT|UPDATE|DELETE|MERGE)$/.test(r.command || '') ? (r.affectedRows ?? r.rowCount ?? 0) : 0 };
}

// Leases: at most `maxSessions` driver clients are leased at once (1 = the original
// fully serialized behaviour, kept for PGlite). Write sessions are additionally
// serialized: only one write lease exists at a time. Read sessions (readOnly) may run
// in parallel on other clients, so a slow report cannot block saves and a stuck
// reader cannot block other readers beyond its own client. A lease owns its
// driver/client through BEGIN, savepoints, COMMIT and cleanup.
export function sessionEngine(kind, driver, { acquireTimeoutMs = 5000, maxPending = 32, maxSessions = 1 } = {}) {
  if (!Number.isSafeInteger(acquireTimeoutMs) || acquireTimeoutMs <= 0 || !Number.isSafeInteger(maxPending) || maxPending < 0) throw new RangeError('Invalid session queue limits');
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1) throw new RangeError('Invalid session pool size');
  let closed = false;
  let poisoned = null;
  let shutdown;
  const active = new Set();
  let writer = null;
  const waiters = [];
  const idle = [];
  const closedError = () => poisoned
    ? engineError('ENGINE_CLOSED', `Books engine stopped: ${poisoned.message || poisoned}`, poisoned)
    : engineError('ENGINE_CLOSED', 'Database engine is closed');
  const canGrant = write => active.size < maxSessions && !(write && writer);
  function take(write) { const token = { write }; active.add(token); if (write) writer = token; return token; }
  function release(token) {
    if (!active.delete(token)) return;
    if (writer === token) writer = null;
    if (!active.size) for (const resolve of idle.splice(0)) resolve();
    wake();
  }
  function wake() {
    // FIFO among grantable waiters: a queued writer never blocks readers behind it.
    for (let i = 0; i < waiters.length && active.size < maxSessions;) {
      const waiter = waiters[i];
      if (canGrant(waiter.write)) { waiters.splice(i, 1); waiter.grant(take(waiter.write)); }
      else i++;
    }
  }
  function poison(cause) {
    if (!poisoned) poisoned = cause instanceof Error ? cause : new Error(String(cause));
    closed = true;
    for (const waiter of waiters.splice(0)) waiter.fail(closedError());
  }
  async function lease(signal, write) {
    if (closed) throw closedError();
    if (signal?.aborted) throw aborted();
    let token;
    if (!canGrant(write) || waiters.length) {
      if (waiters.length >= maxPending) throw engineError('QUEUE_FULL', 'Database session queue is full');
      token = await new Promise((resolve, reject) => {
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
        const waiter = {
          write,
          grant: reservation => { cleanup(); resolve(reservation); },
          fail: error => { cleanup(); reject(error); },
        };
        const cancel = () => { const i = waiters.indexOf(waiter); if (i >= 0) waiters.splice(i, 1); cleanup(); reject(signal?.aborted ? aborted() : engineError('ACQUIRE_TIMEOUT', 'Timed out waiting for a database session')); };
        const timer = setTimeout(cancel, acquireTimeoutMs);
        waiters.push(waiter);
        signal?.addEventListener('abort', cancel, { once: true });
        wake();
      });
    }
    else token = take(write);
    if (closed) { release(token); throw closedError(); }
    if (signal?.aborted) { release(token); throw aborted(); }
    try { return { token, connection: await driver.acquire({ readOnly: !write }) }; }
    catch (err) { release(token); throw err; }
  }
  const sessions = new Set();
  const engine = {
    kind,
    capabilities: Object.freeze({ serializedSessions: true, serializedWrites: true, parallelReads: maxSessions > 1, realCancel: !!driver.realCancel, maxSessions, exactNumericText: true, physicalBackup: false, immediateAbort: !!driver.immediateAbort, operationDeadline: !!driver.operationDeadline, serverStatementTimeout: !!driver.serverStatementTimeout }),
    // Health for the books server: after a failed reset the cause is kept and shown.
    health() {
      if (poisoned) return { ok: false, state: 'stopped', error: `Books engine stopped: ${poisoned.message || poisoned}`, cause: poisoned };
      return closed ? { ok: false, state: 'closed', error: 'Database engine is closed' } : { ok: true, state: 'open', activeSessions: active.size, writer: !!writer, pending: waiters.length };
    },
    async openSession({ signal, requireServerTimeout = false, readOnly = false } = {}) {
      if (requireServerTimeout && !driver.serverStatementTimeout) throw engineError('UNSUPPORTED_CAPABILITY', 'This engine cannot enforce server statement timeouts');
      const { token, connection } = await lease(signal, !readOnly);
      if (closed) { try { await connection.reset(); } finally { release(token); } throw closedError(); }
      let tail = Promise.resolve();
      let closing = false;
      let inFlight = false;
      let closePromise;
      const run = operation => {
        if (closing) return Promise.reject(engineError('SESSION_CLOSED', 'Database session is closed'));
        const pending = tail.then(async () => {
          if (signal?.aborted) throw aborted();
          let answer;
          inFlight = true;
          try { answer = await operation(); }
          finally { inFlight = false; }
          if (signal?.aborted) throw engineError('OUTCOME_UNKNOWN', 'Request abandoned during execution; reconcile before retrying');
          return answer;
        });
        tail = pending.catch(() => {});
        return pending;
      };
      const session = {
        query: (text, params = []) => run(async () => result(await connection.query(text, params))),
        exec: text => run(async () => (await connection.exec(text)).map(result)),
        begin: () => session.query('BEGIN'),
        async commit() {
          // COMMIT must never be cut by statement_timeout (57014 would look like
          // "not committed" while the server may already have made it durable).
          if (driver.serverStatementTimeout) {
            try { await session.query('SET LOCAL statement_timeout = 0'); }
            catch (err) { if (err.code !== '25P02') throw err; } // aborted txn: COMMIT below reports ROLLBACK
          }
          let sent = false;
          let answer;
          try {
            answer = await run(async () => { sent = true; return result(await connection.query('COMMIT', [])); });
          }
          catch (err) {
            // Before the COMMIT was handed to the driver nothing was committed.
            if (!sent) throw err;
            // Plan v3 6.3: every error or timeout during COMMIT is outcome-unknown;
            // the caller must reconcile (idempotency key, Plan v3 section 7) before retrying.
            throw Object.assign(engineError('COMMIT_OUTCOME_UNKNOWN', 'Commit acknowledgement unavailable; reconcile before retrying', err), { sqlstate: err.code });
          }
          if (answer.command === 'ROLLBACK') throw engineError('25P02', 'Transaction was rolled back instead of committed');
          return answer;
        },
        rollback: () => session.query('ROLLBACK'),
        close() {
          if (closePromise) return closePromise;
          closing = true;
          signal?.removeEventListener('abort', abandon);
          closePromise = (async () => {
            await tail;
            try { await connection.reset(); }
            catch (err) {
              // Plan v3 6.4: keep the cause, refuse queued work, close the driver.
              poison(err);
              throw err;
            }
            finally {
              sessions.delete(session);
              release(token);
              if (poisoned && !shutdown) engine.close().catch(() => {});
            }
          })();
          return closePromise;
        },
      };
      const abandon = () => {
        // A cancellation-capable driver owns termination; close still waits for
        // drain/reset and must never release a live abandoned query for reuse.
        if (inFlight) Promise.resolve().then(() => connection.cancel?.()).catch(() => {});
        session.close().catch(() => {});
      };
      sessions.add(session);
      signal?.addEventListener('abort', abandon, { once: true });
      if (signal?.aborted) { await session.close(); throw aborted(); }
      return session;
    },
    async query(text, params, options) {
      if (options?.requireServerTimeout && !driver.serverStatementTimeout) throw engineError('UNSUPPORTED_CAPABILITY', 'This engine cannot enforce server statement timeouts');
      const session = await engine.openSession(options);
      return withCleanup(session, () => session.query(text, params));
    },
    async exec(text, options) {
      const session = await engine.openSession(options);
      return withCleanup(session, () => session.exec(text));
    },
    async transaction(fn, options) {
      const session = await engine.openSession(options);
      return withCleanup(session, async () => {
        await session.begin();
        const output = await fn(session);
        await session.commit();
        return output;
      });
    },
    close() {
      if (shutdown) return shutdown;
      closed = true;
      shutdown = (async () => {
        try { await Promise.all([...sessions].map(s => s.close())); }
        finally {
          for (const waiter of waiters.splice(0)) waiter.fail(closedError());
          while (active.size) await new Promise(resolve => idle.push(resolve));
          await driver.close();
        }
      })();
      return shutdown;
    },
  };
  return engine;
}

// A cleanup failure must never hide an uncertain COMMIT or the original SQLSTATE.
async function withCleanup(session, operation) {
  let failed = false;
  let original;
  let output;
  try { output = await operation(); }
  catch (error) { failed = true; original = error; }
  try { await session.close(); }
  catch (error) { if (!failed) throw error; }
  if (failed) throw original;
  return output;
}
