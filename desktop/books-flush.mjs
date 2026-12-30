// Fix 222: a save is not finished until the books file is flushed to disk.
// PGlite starts with flush off (-F) and its folder layer does not flush. This turns both on.
// A folder flush is not a disk failure. A file flush that throws stops further saves.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DISK_STOP_TEXT = "Disk write failed. SJMR stopped saving to protect your books. Close and restart SJMR; your last saved work is recovered automatically.";
export const DISK_UNCERTAIN_TEXT = "This save may or may not be stored. Check before entering it again.";
const EIO = 29;

/**
 * Fix 223: books made by the node test runner in the temp folder skip the disk flush and the baseline.
 * Every test makes a fresh folder (about 970 files); flushing all of them on a real Windows disk made the
 * Windows test files take 41 minutes instead of 4. Only the node test runner sets NODE_TEST_CONTEXT, and
 * SJMR_TEST_FORCE_FLUSH=1 turns the flush back on for a test that needs it. Real books never match.
 */
export function testRunSkipsFlush(dir, env = process.env) {
  if (!dir || !env.NODE_TEST_CONTEXT || env.SJMR_TEST_FORCE_FLUSH === "1") return false;
  const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(String(dir || "")));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

const state = {
  unsafe: false,
  reason: "",
  fileFlushes: 0,
  dirFlushes: 0,
  readOnlyFlushSkips: 0,
};

export function resetFlushCounts() {
  state.fileFlushes = 0;
  state.dirFlushes = 0;
}

export function resetFlushState() {
  state.unsafe = false;
  state.reason = "";
  resetFlushCounts();
}

const READ_ONLY_FLUSH_CODES = new Set(["EPERM", "EBUSY", "EACCES", "UNKNOWN"]);

/** True when the file was opened for reading only (O_ACCMODE = 3, O_RDONLY = 0). */
function readOnlyHandle(stream) {
  return typeof stream?.flags === "number" && (stream.flags & 3) === 0;
}

export function flushCounts() {
  return { fileFlushes: state.fileFlushes, dirFlushes: state.dirFlushes };
}

export function diskStopped() {
  return state.unsafe;
}

/** Short code of the flush failure (for example EPERM), shown in the status so a stop can be diagnosed. */
export function diskStopReason() {
  return state.unsafe ? state.reason : "";
}

const unsafeListeners = [];

/** Fix 225: the books engine runs in a worker; the worker tells the main thread when a file flush failed. */
export function onUnsafe(listener) {
  unsafeListeners.push(listener);
}

/** Fix 225: the main thread mirrors the worker's flush failure here, so every write is refused. */
export function setDiskStopped(reason) {
  state.unsafe = true;
  state.reason = String(reason || "").slice(0, 180);
}

export function markUnsafe(err) {
  state.unsafe = true;
  state.reason = String(err && err.code ? err.code : err && err.message ? err.message : err).slice(0, 180);
  for (const listener of unsafeListeners) {
    try {
      listener(state.reason);
    } catch {
      /* the flag is what stops the next save */
    }
  }
  try {
    console.error(`[books] disk flush failed ${state.reason}`);
  } catch {
    /* the flag is what stops the next save */
  }
}

export function diskStopError() {
  const err = new Error(DISK_STOP_TEXT);
  err.code = "DISK_STOP";
  return err;
}

export function diskUncertainError() {
  const err = new Error(DISK_UNCERTAIN_TEXT);
  err.code = "DISK_UNSAFE";
  return err;
}

/** True when this statement can change the books. A read or a rollback still runs after a disk failure. */
export function sqlChangesBooks(text) {
  const s = String(text || "").trim().replace(/^\(+/, "");
  if (/^(select|show|explain|rollback)\b/i.test(s)) return false;
  return true;
}

/**
 * Fix 225 (tests only): inside the node test runner, SJMR_TEST_FSYNC_DELAY_MS makes every file flush slow and
 * SJMR_TEST_FSYNC_FAIL_AFTER=<n> makes flush number n+1 and later fail with EIO. Real books never have NODE_TEST_CONTEXT.
 * Returns a function that puts the real flush back, or null when nothing was changed.
 */
export function installTestFsyncFault(env = process.env) {
  if (!env.NODE_TEST_CONTEXT) return null;
  const delay = Number(env.SJMR_TEST_FSYNC_DELAY_MS || 0);
  const failAfter = env.SJMR_TEST_FSYNC_FAIL_AFTER;
  if (!delay && failAfter === undefined) return null;
  const real = fs.fsyncSync;
  let count = 0;
  fs.fsyncSync = (fd) => {
    count += 1;
    if (failAfter !== undefined && count > Number(failAfter)) {
      const err = new Error("EIO: i/o error (test)");
      err.code = "EIO";
      throw err;
    }
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    return real(fd);
  };
  return () => {
    fs.fsyncSync = real;
  };
}

export function flushStartParams(PGlite) {
  const base = Array.isArray(PGlite?.defaultStartParams) ? PGlite.defaultStartParams : [];
  return [...base.filter((flag) => flag !== "-F"), "-c", "wal_sync_method=fsync", "-c", "synchronous_commit=on", "-c", "full_page_writes=on"];
}

/** Install the file flush on the engine module passed into preRun. Folders return success. */
export function installFlushHook(mod) {
  const FS = mod?.FS;
  // Fix 933: PGlite 0.5.17 keeps its folder layer on the module itself; older versions kept it in FS.filesystems.
  const ops = (FS?.filesystems?.NODEFS || mod?.NODEFS)?.stream_ops;
  if (!ops) return false;
  ops.fsync = (stream) => {
    if (!FS.isFile(stream?.node?.mode) || typeof stream?.nfd !== "number") {
      state.dirFlushes += 1;
      return 0;
    }
    try {
      fs.fsyncSync(stream.nfd);
      state.fileFlushes += 1;
      return 0;
    } catch (err) {
      // Windows refuses to flush a handle that was opened read-only (EPERM / EBUSY / EACCES). Such a handle never wrote anything,
      // so there is nothing to lose; the handle that wrote the data is flushed by its own call. A writable handle still stops saving.
      if (readOnlyHandle(stream) && READ_ONLY_FLUSH_CODES.has(err && err.code)) {
        state.readOnlyFlushSkips += 1;
        return 0;
      }
      markUnsafe(err);
      throw new FS.ErrnoError(EIO);
    }
  };
  return true;
}

/**
 * Opens a books folder. flushOff uses the old engine (power-cut unsafe).
 * The flush is installed before start-up, on the preRun module, not after the books are already open.
 * Disposable probes (books-rescue probeBooksFolder, the safety-copy check, in-memory tests) stay on the plain engine.
 */
export function mountBooks(PGlite, NodeFS, dir, { flushOff = false, loadDataDir = null } = {}) {
  if (flushOff) return new PGlite({ fs: new NodeFS(dir), ...(loadDataDir ? { loadDataDir } : {}) });
  const base = new NodeFS(dir);
  const original = base.init.bind(base);
  base.init = async (pg, opts) => {
    const out = await original(pg, opts);
    const pre = out?.emscriptenOpts?.preRun;
    if (Array.isArray(pre)) pre.push((mod) => installFlushHook(mod));
    return out;
  };
  return new PGlite({
    fs: base,
    startParams: flushStartParams(PGlite),
    ...(loadDataDir ? { loadDataDir } : {}),
  });
}

export async function confirmFlush(db) {
  const found = await db.query("select name, setting from pg_settings where name in ('fsync','wal_sync_method','synchronous_commit','full_page_writes')");
  const map = {};
  for (const row of found.rows || []) map[row.name] = row.setting;
  const settingsOk = map.fsync === "on" && map.wal_sync_method === "fsync" && map.synchronous_commit === "on" && map.full_page_writes === "on";
  return { ok: settingsOk && state.fileFlushes > 0, map, ...flushCounts() };
}

export function baselineMarker(dataDir) {
  return `${path.resolve(dataDir)}.flush-baseline.json`;
}

function walkFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    let st;
    try {
      st = fs.lstatSync(file);
    } catch {
      continue;
    }
    if (st.isDirectory()) walkFiles(file, out);
    else if (st.isFile()) out.push(file);
  }
  return out;
}

/** Flush every file we can open. A file already open by the books is skipped, not treated as a dead disk. */
export function baselineFiles(dataDir) {
  const files = walkFiles(dataDir);
  let flushed = 0;
  let skipped = 0;
  for (const file of files) {
    let fd = null;
    try {
      fd = fs.openSync(file, "r+");
      fs.fsyncSync(fd);
      flushed += 1;
    } catch (err) {
      const code = err && err.code;
      if (code === "EBUSY" || code === "EPERM" || code === "EACCES" || code === "UNKNOWN") {
        skipped += 1;
        continue;
      }
      markUnsafe(err);
      throw err;
    } finally {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* the flush already happened */
        }
      }
    }
  }
  return { files: files.length, flushed, skipped };
}

export function writeBaselineMarker(file, extra = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, JSON.stringify({ at: new Date().toISOString(), ...extra }));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function clearBaselineMarker(dataDir) {
  try {
    fs.rmSync(baselineMarker(dataDir), { force: true });
  } catch {
    /* missing is fine */
  }
}

/**
 * Fix 223: the same flush as baselineFiles, but in small time slices. After every `sliceMs` of work the loop gives
 * the event loop a turn, so the HTTP server keeps answering the other PCs while the files are flushed.
 * `flushFile(fd)` and `yieldTurn()` can be replaced in a test.
 */
export async function baselineFilesAsync(dataDir, opts = {}) {
  const sliceMs = Number.isFinite(opts.sliceMs) ? opts.sliceMs : 25;
  const flushFile = opts.flushFile || ((fd) => fs.fsyncSync(fd));
  const yieldTurn = opts.yieldTurn || (() => new Promise((resolve) => setImmediate(resolve)));
  const files = walkFiles(dataDir);
  const total = files.length;
  let flushed = 0;
  let skipped = 0;
  const skippedNames = [];
  let done = 0;
  let sliceStart = Date.now();
  let lastReported = -1;
  for (const file of files) {
    if (opts.shouldAbort && opts.shouldAbort()) return { files: total, flushed, skipped, skippedNames, aborted: true };
    let fd = null;
    try {
      fd = fs.openSync(file, "r+");
      flushFile(fd);
      flushed += 1;
    } catch (err) {
      const code = err && err.code;
      if (code === "EBUSY" || code === "EPERM" || code === "EACCES" || code === "UNKNOWN") {
        skipped += 1;
        if (skippedNames.length < 20) skippedNames.push(path.relative(dataDir, file));
      } else {
        markUnsafe(err);
        throw err;
      }
    } finally {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* the flush already happened */
        }
      }
    }
    done += 1;
    if (opts.onProgress) {
      const pct = Math.floor((done * 10) / Math.max(1, total));
      if (pct !== lastReported || done === total) {
        lastReported = pct;
        opts.onProgress({ done, total });
      }
    }
    if (Date.now() - sliceStart >= sliceMs) {
      await yieldTurn();
      sliceStart = Date.now();
    }
  }
  return { files: total, flushed, skipped, skippedNames, aborted: false };
}

/** Fix 223: while the baseline runs, the books answer a plain "preparing" message and nothing writes. */
export function preparingAnswer(pathname, method, state) {
  if (!state || !state.active) return null;
  const path_ = String(pathname || "");
  if (!path_.startsWith("/__desktop/")) return null;
  if (path_ === "/__desktop/books-status" && String(method || "GET").toUpperCase() === "GET") return null;
  return {
    status: 503,
    retryAfter: 5,
    body: {
      ok: false,
      error: "books-preparing",
      message: `SJMR is preparing your books for safe saving (${state.done} of ${state.total} files). Please wait a moment and try again.`,
      done: state.done,
      total: state.total,
    },
  };
}

const MAX_BASELINE_ATTEMPTS = 3;

export function baselineAttemptsFile(dataDir) {
  return `${path.resolve(dataDir)}.flush-baseline-attempts.json`;
}

/** Counts a baseline run that skipped files. The same files three times in a row = a partial marker, never an endless repeat. */
export function noteBaselineAttempt(dataDir, skippedNames) {
  const file = baselineAttemptsFile(dataDir);
  let previous;
  try {
    previous = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    previous = null;
  }
  const key = [...skippedNames].sort().join("|");
  const count = previous && previous.key === key ? Number(previous.count || 0) + 1 : 1;
  try {
    fs.writeFileSync(file, JSON.stringify({ key, count, at: new Date().toISOString() }));
  } catch {
    /* the count is a convenience */
  }
  return { count, partial: count >= MAX_BASELINE_ATTEMPTS };
}

export function clearBaselineAttempts(dataDir) {
  try {
    fs.rmSync(baselineAttemptsFile(dataDir), { force: true });
  } catch {
    /* missing is fine */
  }
}

/**
 * Fix 224: a save is already on disk when it is acknowledged (the log is flushed at every commit), so a checkpoint is
 * only for a faster restart and for backups. Each one flushes many files and the books server answers nobody while it
 * runs (120-900 ms in one performance log, about 20 a minute-and-a-half). Quiet time before one after a save, and
 * the timer between them, are long enough that a busy office is not interrupted every few seconds.
 * A checkpoint still runs at close, before a safety copy and before a restore (those call it directly).
 */
export const CHECKPOINT_TIMING = Object.freeze({ everyMs: 300_000, idleMs: 30_000 });
