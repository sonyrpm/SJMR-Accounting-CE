// Fix 225: one way to open and use a books engine.
//  - "worker" (default): PGlite runs in desktop/books-worker.mjs, so a slow disk flush cannot freeze the HTTP server.
//  - "thread" (old way, `booksInThread` in books/protection.json): PGlite runs inside this process, as before Fix 225.
// Both give the same methods: query, exec, transaction, dumpDataDir, close, confirmFlush, baseline, waitReady.
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { baselineFilesAsync, confirmFlush, installTestFsyncFault, mountBooks, resetFlushCounts, setDiskStopped } from "./books-flush.mjs";

export const ENGINE_STOPPED_TEXT = "The books engine stopped unexpectedly. Close and restart SJMR Accounting; your last saved work is recovered automatically.";
export const ENGINE_UNCERTAIN_TEXT = `This save may or may not be stored. Check before entering it again. ${ENGINE_STOPPED_TEXT}`;

// Pre-merge review finding 1 (2026-11-04): a COMMIT sent inside a transaction that already failed does not raise an error. The server answers
// the command ROLLBACK, so an engine that only returns the result reports a save that was NOT stored as stored (reproduced on the real PGlite and
// on PostgreSQL 16: begin, insert, a caught SQL error, commit -> no error, 0 rows). These helpers are the one place that says so.
const COMMIT_TEXT = /^(commit|end)(\s+(work|transaction))?(\s+and\s+(no\s+)?chain)?\s*;?\s*$/i;
export const isCommitText = (text) => COMMIT_TEXT.test(String(text ?? "").trim());
/** True when `text` is a plain COMMIT and the server answer (one result or a list) says ROLLBACK. */
export function commitRolledBack(text, result) {
  if (!isCommitText(text) || !result) return false;
  return (Array.isArray(result) ? result : [result]).some((r) => r && String(r.command || "").toUpperCase() === "ROLLBACK");
}
export const COMMIT_ROLLED_BACK_TEXT = "The save was not stored: the database cancelled it. Nothing was saved. Check the entry and save again.";
export const COMMIT_UNCERTAIN_TEXT = "The connection to the database was lost while the save was being stored, so it may or may not be saved. Check before entering it again.";
export const commitRolledBackError = () => Object.assign(new Error(COMMIT_ROLLED_BACK_TEXT), { code: "COMMIT_ROLLED_BACK" });
export const commitUncertainError = () => Object.assign(new Error(COMMIT_UNCERTAIN_TEXT), { code: "COMMIT_UNCERTAIN" });

/** Returns `result` unchanged, or throws when it is the answer of a COMMIT that was rolled back. */
export function checkedCommit(text, result) {
  if (commitRolledBack(text, result)) throw commitRolledBackError();
  return result;
}

export function enginePaths(install) {
  const base = path.join(install, "node_modules", "@electric-sql", "pglite", "dist");
  return {
    pgliteHref: pathToFileURL(path.join(base, "index.js")).href,
    nodefsHref: pathToFileURL(path.join(base, "fs", "nodefs.js")).href,
  };
}

function rebuildError(payload) {
  const err = new Error(payload?.message || "The books engine failed.");
  for (const [key, value] of Object.entries(payload || {})) {
    if (key === "message") continue;
    try {
      err[key] = value;
    } catch {
      /* a read-only field is not worth failing for */
    }
  }
  return err;
}

class WorkerEngine {
  constructor(options) {
    this.kind = "worker";
    this.dead = false;
    this.nextId = 1;
    this.pending = new Map();
    this.progress = null;
    this.closing = false;
    this.booksDir = options.memory ? "" : options.dir || "";
    this.worker = new Worker(new URL("./books-worker.mjs", import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 4096 },
    });
    this.worker.unref();
    this.worker.on("message", (msg) => this.onMessage(msg));
    this.worker.on("error", (err) => this.fail(err));
    this.worker.on("exit", () => this.fail(null));
    this.waitReady = this.start(options);
  }

  async start(options) {
    const args = { ...options };
    const transfer = [];
    if (args.loadDataDir) {
      // A File/Blob cannot be handed over without a copy; the bytes are transferred instead.
      args.loadDataDir = args.loadDataDir instanceof ArrayBuffer ? args.loadDataDir : await args.loadDataDir.arrayBuffer();
      transfer.push(args.loadDataDir);
    }
    await this.call("open", args, transfer);
  }

  onMessage(msg) {
    if (msg && msg.event === "unsafe") {
      setDiskStopped(msg.reason);
      return;
    }
    if (msg && msg.event === "progress") {
      if (this.progress) this.progress({ done: msg.done, total: msg.total });
      return;
    }
    const waiting = this.pending.get(msg?.id);
    if (!waiting) return;
    this.pending.delete(msg.id);
    if (msg.ok) waiting.resolve(msg.result);
    else waiting.reject(rebuildError(msg.error));
  }

  fail(err) {
    if (this.closing && !err) return;
    if (this.dead) return;
    this.dead = true;
    if (!this.closing) {
      try {
        console.error("[books] engine stopped", err instanceof Error ? err.message : "worker exited");
      } catch {
        /* the pending requests are rejected below */
      }
    }
    for (const waiting of this.pending.values()) {
      const stopped = new Error(waiting.changes ? ENGINE_UNCERTAIN_TEXT : ENGINE_STOPPED_TEXT);
      stopped.code = "ENGINE_STOPPED";
      waiting.reject(stopped);
    }
    this.pending.clear();
  }

  call(op, args, transfer = [], changes = false) {
    if (this.dead) {
      const stopped = new Error(ENGINE_STOPPED_TEXT);
      stopped.code = "ENGINE_STOPPED";
      return Promise.reject(stopped);
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, changes });
      this.worker.postMessage({ id, op, args }, transfer);
    });
  }

  query(text, params) {
    return this.call("query", { text, params: Array.isArray(params) ? params : [] }, [], true).then((r) => checkedCommit(text, r));
  }

  exec(text) {
    return this.call("exec", { text }, [], true).then((r) => checkedCommit(text, r));
  }

  async transaction(fn) {
    await this.exec("begin");
    try {
      const out = await fn({ query: (t, p) => this.query(t, p), exec: (t) => this.exec(t) });
      await this.exec("commit");
      return out;
    } catch (err) {
      try {
        await this.exec("rollback");
      } catch {
        /* the first error is the one to report */
      }
      throw err;
    }
  }

  async dumpDataDir(format) {
    return new Blob([await this.call("dump", { format })]);
  }

  /** Fix 955: writes the open books folder (`booksDir`) as it is into the tar file `file` (see books-snapshot.mjs). */
  snapshotTar(file) {
    if (!this.booksDir) return Promise.reject(new Error("These books are not in a folder."));
    return this.call("snapshot", { dir: this.booksDir, file });
  }

  confirmFlush() {
    return this.call("confirm", {});
  }

  baseline(dir, { shouldAbort, onProgress } = {}) {
    this.progress = (p) => {
      if (onProgress) onProgress(p);
      if (shouldAbort && shouldAbort()) this.worker.postMessage({ op: "abort" });
    };
    if (shouldAbort && shouldAbort()) this.worker.postMessage({ op: "abort" });
    return this.call("baseline", { dir }).finally(() => {
      this.progress = null;
    });
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    if (!this.dead) {
      this.worker.postMessage({ op: "abort" });
      let timer = null;
      try {
        await Promise.race([
          this.call("close", {}),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("The books engine did not close in time.")), 30_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        this.dead = true;
        await this.worker.terminate();
      }
      return;
    }
    await this.worker.terminate();
  }
}

class ThreadEngine {
  constructor(options) {
    this.kind = "thread";
    this.closed = false;
    this.abort = false;
    this.waitReady = this.open(options);
  }

  async open(options) {
    resetFlushCounts();
    this.restoreFsync = installTestFsyncFault();
    const { PGlite } = await import(options.pgliteHref);
    if (options.memory) {
      this.db = new PGlite(options.loadDataDir ? { loadDataDir: options.loadDataDir } : {});
    } else {
      const { NodeFS } = await import(options.nodefsHref);
      this.db = mountBooks(PGlite, NodeFS, options.dir, {
        flushOff: !!options.flushOff,
        ...(options.loadDataDir ? { loadDataDir: options.loadDataDir } : {}),
      });
    }
    await this.db.waitReady;
  }

  query(text, params) {
    return this.db.query(text, params).then((r) => checkedCommit(text, r));
  }

  exec(text) {
    return this.db.exec(text).then((r) => checkedCommit(text, r));
  }

  transaction(fn) {
    return this.db.transaction(fn);
  }

  dumpDataDir(format) {
    return this.db.dumpDataDir(format);
  }

  confirmFlush() {
    return confirmFlush(this.db);
  }

  baseline(dir, opts = {}) {
    return baselineFilesAsync(dir, opts);
  }

  async close() {
    const db = this.db;
    this.db = null;
    try {
      if (db && typeof db.close === "function") await db.close();
    } finally {
      if (this.restoreFsync) this.restoreFsync();
    }
  }
}

/**
 * Starts a books engine. `options`: { pgliteHref, nodefsHref, dir, flushOff, loadDataDir, memory }.
 * `inThread: true` is the old way (books/protection.json `booksInThread`). `loadDataDir` is a Uint8Array/ArrayBuffer (a worker takes it over).
 */
export function createEngine(options, { inThread = false } = {}) {
  const engine = inThread ? new ThreadEngine(options) : new WorkerEngine(options);
  engine.waitReady.catch(() => {});
  return engine;
}
