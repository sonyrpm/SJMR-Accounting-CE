// PSQL Phase 5 (Plan v3 4-6): the native PostgreSQL books engine used by desktop/books-server.mjs for a company whose
// storage descriptor says engine=native. Behind the native flag (OFF by default). Same shape as the PGlite engine the
// books server already drives (query / exec / transaction / waitReady / confirmFlush / baseline / close), so the save queue,
// txSession, idempotent saves and every action run unchanged.
//
// - Pool of 8 per open company (Plan 6.2/8.1): ONE writer connection runs every write, transaction and the statements of the
//   session holding a transaction, in queue order (the books server's per-company write queue). Up to 7 read-only connections
//   (default_transaction_read_only=on) run plain reads in parallel; a read that turns out to write is refused by the server
//   (25006) and re-run on the writer, so a misclassified statement can never write outside the queue.
// - Result shapes match what PGlite returns today (Phase 3 finding): int8 -> number (bigint above 2^53), numeric -> text,
//   date/timestamp/timestamptz -> Date (UTC), json/jsonb -> objects.
// - CHECKPOINT is skipped: it needs pg_checkpoint/superuser, and on native the WAL gives durability (Plan 4.5, 8.1).
// - Durability settings are checked with SHOW at open (Plan 4.5); the cluster identity is checked against the descriptor.
// - Real cancel from a side connection on close/timeout (Plan 6.1).
import pg from "pg";
import { commitRolledBack, commitRolledBackError, commitUncertainError, isCommitText } from "./books-engine-client.mjs";

export const NATIVE_CONTRACT = Object.freeze({ version: 1, backend: "native", preservesLegacyResults: true, physicalArchive: "none", transactionOwner: "books-server-save-queue" });

const int8 = (v) => { const b = BigInt(v); return Number.isSafeInteger(Number(b)) ? Number(b) : b; };
export function pgliteLikeTypes() {
  const t = new pg.TypeOverrides();
  t.setTypeParser(20, int8);
  t.setTypeParser(1016, (v) => pg.types.arrayParser.create(v, int8).parse());
  t.setTypeParser(1082, (v) => new Date(`${v}T00:00:00Z`));
  t.setTypeParser(1114, (v) => new Date(`${v.replace(" ", "T")}Z`));
  // numeric stays text (PGlite default); timestamptz parsed by pg as Date (session TimeZone is UTC)
  return t;
}
const shape = (r) => ({ rows: r.rows || [], fields: (r.fields || []).map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })), command: r.command || "", affectedRows: /^(INSERT|UPDATE|DELETE|MERGE)$/.test(r.command || "") ? r.rowCount ?? 0 : 0 });
const err = (code, message) => Object.assign(new Error(message), { code });

/** One writer connection can run only one query at a time. Later calls wait here instead of calling client.query while one is still running. */
export function chainCalls() {
  let tail = Promise.resolve();
  return (fn) => {
    const job = tail.then(fn, fn);
    tail = job.then(() => {}, () => {});
    return job;
  };
}

export { nativeFlagOn, nativeConnection } from "./storage-descriptor.mjs";

/** True when an error means the connection itself is gone (server restarted, socket closed), not a SQL error. */
export function isConnectionLost(e) {
  const code = String((e && e.code) || "");
  if (/^(57P01|57P02|57P03|08)/.test(code) || /^(ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)$/.test(code)) return true;
  return /connection terminated|terminating connection|client has encountered a connection error|not queryable|Connection closed/i.test(String((e && e.message) || ""));
}

/**
 * Audit item 5 (M5 follow-up): does a transaction stay open after this SQL text? The text may hold several statements, may start
 * with comments or spaces, and may spell the keywords in any case ("BEGIN; insert ...; commit"). A lost connection inside an open
 * transaction cancels the save; a wrong "no transaction" answer would silently continue it on a new connection. Splitting
 * ignores quotes and dollar quotes, so a ';' inside a text value can only make the answer more cautious (an extra statement
 * that matches nothing), never hide a begin / commit at the start of a statement.
 * @param {string} text SQL text sent to the engine
 * @param {boolean} inTx state before the text
 * @returns {boolean} state after the text
 */
// Splits SQL text into statements the way the server reads it: a ";" inside a quoted text ('..', ".."), a dollar-quoted text ($$..$$ / $tag$..$tag$)
// or a comment does NOT end a statement, so a saved value such as 'x; commit' cannot be taken for a commit.
export function splitSqlStatements(text) {
  const src = String(text || "");
  const out = [];
  let cur = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (two === "--") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; cur += " "; continue; }
    if (two === "/*") {
      let depth = 1; i += 2;
      while (i < src.length && depth > 0) {
        if (src.startsWith("/*", i)) { depth++; i += 2; } else if (src.startsWith("*/", i)) { depth--; i += 2; } else i++;
      }
      cur += " "; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === c) { if (src[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      cur += c + c; // the content is not needed to tell the statement kind
      i = j + 1; continue;
    }
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
      if (m) {
        const close = src.indexOf(m[0], i + m[0].length);
        cur += "''";
        i = close < 0 ? src.length : close + m[0].length; continue;
      }
    }
    if (c === ";") { out.push(cur); cur = ""; i++; continue; }
    cur += c; i++;
  }
  out.push(cur);
  return out;
}

export function txStateAfter(text, inTx) {
  let state = Boolean(inTx);
  for (const part of splitSqlStatements(text)) {
    const stmt = part.trim();
    if (!stmt) continue;
    if (/^(begin|start\s+transaction)\b/i.test(stmt)) state = true;
    else if (/^rollback\s+(prepared|to)\b/i.test(stmt) || /^rollback\s+work\s+to\b/i.test(stmt)) continue; // savepoint rollback keeps the transaction open
    else if (/^commit\s+prepared\b/i.test(stmt)) continue;
    else if (/^(commit|rollback|end|abort)\b/i.test(stmt)) state = false;
  }
  return state;
}

export function createNativeBooksEngine({ connection, database, clusterId = null, statementTimeoutMs = 60_000, cancelGraceMs = 2000, poolSize = 8, clientFactory = null }) {
  const { clusterId: _ignored, ...conn } = connection || {};
  const cfg = { ...conn, database, types: pgliteLikeTypes(), connectionTimeoutMillis: 10_000, application_name: "sjmr-books" };
  const makeClient = () => (clientFactory ? clientFactory(cfg) : new pg.Client(cfg));
  let client = makeClient();
  let broken = null;
  let inFlight = null;
  let inTx = false; // M5: a lost connection inside a transaction is never silently replaced
  let closed = false;
  const watch = (c) => c.on("error", (e) => { if (c === client) broken = e; });
  watch(client);
  const stats = { checkpointsSkipped: 0, statements: 0 };
  const inspectConnection = async (c, { durability = true } = {}) => {
    const r = (await c.query("select (select system_identifier::text from pg_control_system()) as cluster, current_database() as db, current_user as role, current_setting('server_version_num') as v")).rows[0];
    const expected = clusterId || identity?.clusterId;
    if (expected && r.cluster !== String(expected)) throw err("NATIVE_CLUSTER_MISMATCH", "The database service belongs to a different cluster. The books were not opened and nothing was saved.");
    if (r.db !== database) throw err("NATIVE_DATABASE_MISSING", "The company database name does not match. Nothing was saved.");
    if (durability) {
      const safe = (await c.query("select current_setting('fsync') f, current_setting('synchronous_commit') s, current_setting('full_page_writes') p")).rows[0];
      if (safe.f !== "on" || safe.s !== "on" || safe.p !== "on") throw err("NATIVE_DURABILITY", "The database service cannot confirm safe disk writes. Nothing was saved.");
    }
    return { clusterId: r.cluster, database: r.db, role: r.role, serverVersionNum: Number(r.v) };
  };
  const sideChannel = async (text, params) => {
    const side = new pg.Client({ ...cfg, statement_timeout: cancelGraceMs });
    side.on("error", () => {});
    try { await side.connect(); await inspectConnection(side); return (await side.query(text, params)).rows[0]; } finally { await side.end().catch(() => {}); }
  };
  const writer = chainCalls();
  let identity = null;
  const SESSION_SQL = () => `set TimeZone = 'UTC'; set DateStyle = 'ISO, YMD'; set statement_timeout = ${Number(statementTimeoutMs)}; set idle_in_transaction_session_timeout = '60s'`;
  const reconnect = async () => {
    const old = client;
    const wasBroken = broken;
    client = makeClient(); watch(client); connectJob = null;
    try { old.end().catch(() => {}); } catch { /* already gone */ }
    // The 'broken' mark is cleared only when the new connection really works. Cleared earlier, a reconnect that failed (the service still
    // starting) left a client that never connected and every later statement waited for it forever (kit 8k, real PostgreSQL restart).
    try {
      await ensureConnected();
      const setup = client.query(SESSION_SQL()); // runs inside the write chain (called from once)
      await setup;
      identity = await inspectConnection(client);
    } catch (e) { broken = wasBroken || e; throw e; }
    broken = null;
    stats.reconnects = (stats.reconnects || 0) + 1;
  };
  const track = (text) => { inTx = txStateAfter(text, inTx); };
  const once = async (text, params, { count = true } = {}) => {
    if (closed) throw err("ENGINE_CLOSED", "Books engine stopped.");
    if (broken) {
      if (inTx) { inTx = false; throw err("TX_LOST", `The database connection was lost during a save, so the save was cancelled (${broken.message}). Nothing was saved. Try again.`); }
      try { await reconnect(); } catch (e) { if (["NATIVE_CLUSTER_MISMATCH", "NATIVE_DATABASE_MISSING", "NATIVE_DURABILITY"].includes(e.code)) throw e; throw err("NATIVE_UNAVAILABLE", `The SJMR database service is not reachable (${e.code || e.message}). Start SJMR Accounting again; if it repeats, restart the PC.`); }
    }
    if (/^\s*checkpoint\s*;?\s*$/i.test(text)) { stats.checkpointsSkipped++; return [{ rows: [], fields: [], affectedRows: 0 }]; }
    if (count) stats.statements++;
    track(text);
    const p = client.query(text, params && params.length ? params : undefined);
    inFlight = p;
    try { const r = await p; const out = (Array.isArray(r) ? r : [r]).map(shape); if (commitRolledBack(text, out)) throw commitRolledBackError(); return out; }
    catch (e) { if (e && e.code === "COMMIT_ROLLED_BACK") throw e; if (isConnectionLost(e)) { broken = broken || e; if (isCommitText(text)) throw commitUncertainError(); if (inTx) { inTx = false; throw err("TX_LOST", `The database connection was lost during a save, so the save was cancelled (${e.message}). Nothing was saved. Try again.`); } } throw e; }
    finally { if (inFlight === p) inFlight = null; }
  };
  let connectJob = null;
  const ensureConnected = () => {
    if (!connectJob) {
      connectJob = client.connect().catch((e) => {
        if (e && e.code === "3D000") throw err("NATIVE_DATABASE_MISSING", "This company's database is missing on this PC. The books were not opened and nothing was created. Restore from a safety copy or contact support.");
        throw err("NATIVE_UNAVAILABLE", `The SJMR database service is not reachable (${e.code || e.message}). Start SJMR Accounting again; if it repeats, restart the PC.`);
      });
    }
    return connectJob;
  };
  // Queued first, before any caller can enqueue a statement: session setup, then the cluster check.
  const waitReady = writer(async () => {
    await ensureConnected();
    await once(`set TimeZone = 'UTC'; set DateStyle = 'ISO, YMD'; set statement_timeout = ${Number(statementTimeoutMs)}; set idle_in_transaction_session_timeout = '60s'`, undefined, { count: false });
    const r = (await once("select (select system_identifier::text from pg_control_system()) as cluster, current_database() as db, current_user as role, current_setting('server_version_num') as v", undefined, { count: false }))[0].rows[0];
    identity = { clusterId: r.cluster, database: r.db, role: r.role, serverVersionNum: Number(r.v) };
    if (clusterId && r.cluster !== String(clusterId)) throw err("NATIVE_CLUSTER_MISMATCH", "This company's database belongs to a different database service than the one on this PC. The books were not opened.");
    if (r.db !== database) throw err("NATIVE_DATABASE_MISSING", "The company database name does not match. The books were not opened.");
  });
  waitReady.catch(() => {});
  const run = (text, params) => writer(async () => {
    await waitReady;
    return once(text, params);
  });
  const readers = Math.max(0, Number(poolSize) - 1);
  const pool = readers ? new pg.Pool({ ...cfg, max: readers, idleTimeoutMillis: 60_000, application_name: "sjmr-books-read" }) : null;
  pool?.on("error", () => {});
  // Audit BUG-07: each reader connection is set up (UTC, ISO dates, timeout, READ ONLY) and that is awaited once before its first
  // query; a failed setup throws and the connection is discarded instead of being used without read-only.
  const READER_SQL = `set TimeZone = 'UTC'; set DateStyle = 'ISO, YMD'; set statement_timeout = ${Number(statementTimeoutMs)}; set lock_timeout = '2s'; set idle_in_transaction_session_timeout = '60s'; set default_transaction_read_only = on`;
  const readerReady = new WeakSet();
  const readsInFlight = new Set();
  stats.reads = 0; stats.readPeak = 0; stats.readFallbacks = 0;
  const read = async (text, params) => {
    if (!pool) return run(text, params);
    if (closed) throw err("ENGINE_CLOSED", "Books engine stopped.");
    await waitReady;
    const c = await pool.connect();
    if (!readerReady.has(c)) {
      try { await c.query(READER_SQL); await inspectConnection(c); readerReady.add(c); } catch (e) { c.release(e instanceof Error ? e : true); throw e; }
    }
    const p = c.query(text, params && params.length ? params : undefined);
    const entry = { client: c, p };
    readsInFlight.add(entry);
    stats.reads++; stats.readPeak = Math.max(stats.readPeak, readsInFlight.size);
    try { const r = await p; c.release(); return (Array.isArray(r) ? r : [r]).map(shape); }
    catch (e) { c.release(); if (e && e.code === "25006") { stats.readFallbacks++; return null; } throw e; }
    finally { readsInFlight.delete(entry); }
  };
  const engine = {
    kind: "native",
    contract: NATIVE_CONTRACT,
    stats,
    identity: () => identity,
    waitReady,
    async query(text, params) { const out = await run(text, params); return out[out.length - 1]; },
    exec: (text) => run(text),
    /** Plain read on a read-only pool connection; null when the statement turned out to write (caller re-runs it in the write queue). */
    async read(text, params) { const out = await read(text, params); return out ? out[out.length - 1] : null; },
    poolSize: readers + 1,
    async transaction(fn) {
      await run("begin");
      try {
        const v = await fn({ query: (t, p) => engine.query(t, p), exec: (t) => engine.exec(t) });
        await run("commit");
        return v;
      } catch (e) {
        await run("rollback").catch(() => {});
        throw e;
      }
    },
    // Plan 4.5: refuse to open native books unless the server runs with the signed durability settings.
    async confirmFlush() {
      const r = (await run("select current_setting('fsync') f, current_setting('synchronous_commit') s, current_setting('full_page_writes') p"))[0].rows[0];
      const ok = r.f === "on" && r.s === "on" && r.p === "on";
      return ok ? { ok: true } : { ok: false, error: `durability settings fsync=${r.f} synchronous_commit=${r.s} full_page_writes=${r.p}` };
    },
    async baseline() { return { flushed: 0, skipped: false }; },
    async dumpDataDir() { throw err("ENGINE_BACKEND_UNAVAILABLE", "physical archive is PGlite-only; native safety copies use pg_dump (Plan v3 11)"); },
    async cancel() {
      if (!inFlight || !client.processID) return false;
      try { await sideChannel("select pg_cancel_backend($1)", [client.processID]); } catch { /* escalate */ }
      const settled = await Promise.race([inFlight.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), cancelGraceMs))]);
      if (!settled) { try { await sideChannel("select pg_terminate_backend($1)", [client.processID]); } catch { /* destroyed by close */ } }
      return true;
    },
    async close() {
      closed = true;
      if (inFlight) await engine.cancel().catch(() => {});
      for (const r of readsInFlight) { try { await sideChannel("select pg_cancel_backend($1)", [r.client.processID]); } catch { /* ended below */ } }
      await pool?.end().catch(() => {});
      await client.end().catch(() => {});
    },
  };
  return engine;
}
