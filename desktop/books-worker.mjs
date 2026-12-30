// Fix 225: the books engine (PGlite + the disk flush) runs in this worker thread.
// A flush to disk blocks only this thread; the main thread keeps answering every PC.
// Messages: { id, op, args } -> { id, ok, result } or { id, ok: false, error }. Operations run one at a time, in arrival order.
// Only "abort" skips the line (it stops a running baseline).
import { parentPort } from "node:worker_threads";
import { baselineFilesAsync, confirmFlush, installTestFsyncFault, mountBooks, onUnsafe, resetFlushCounts } from "./books-flush.mjs";
import { writeFolderTar } from "./books-snapshot.mjs";

let db = null;
let abort = false;
let chain = Promise.resolve();

installTestFsyncFault();
onUnsafe((reason) => parentPort.postMessage({ event: "unsafe", reason }));

/** Every field PGlite puts on an error (code, detail, position ...) must reach the main thread. */
export function errorPayload(err) {
  const out = { name: "Error", message: String(err && err.message ? err.message : err) };
  if (err && typeof err === "object") {
    out.name = String(err.name || "Error");
    for (const key of Object.keys(err)) {
      const value = err[key];
      if (value === undefined || typeof value === "function") continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
    }
  }
  return out;
}

async function handle(op, args) {
  switch (op) {
    case "open": {
      resetFlushCounts();
      abort = false;
      const { PGlite } = await import(args.pgliteHref);
      const archive = args.loadDataDir ? new File([args.loadDataDir], "pgdata.tar.gz", { type: "application/x-gzip" }) : null;
      if (args.memory) {
        db = new PGlite(archive ? { loadDataDir: archive } : {});
      } else {
        const { NodeFS } = await import(args.nodefsHref);
        db = mountBooks(PGlite, NodeFS, args.dir, {
          flushOff: !!args.flushOff,
          ...(archive ? { loadDataDir: archive } : {}),
        });
      }
      await db.waitReady;
      return {};
    }
    case "query":
      return { result: await db.query(args.text, args.params) };
    case "exec":
      return { result: await db.exec(args.text) };
    case "confirm":
      return { result: await confirmFlush(db) };
    case "baseline": {
      abort = false;
      const result = await baselineFilesAsync(args.dir, {
        shouldAbort: () => abort,
        onProgress: (p) => parentPort.postMessage({ event: "progress", done: p.done, total: p.total }),
      });
      return { result };
    }
    case "dump": {
      const blob = await db.dumpDataDir(args.format);
      const buffer = await blob.arrayBuffer();
      return { result: buffer, transfer: [buffer] };
    }
    case "snapshot": {
      // Fix 955: the books folder as one plain file; everything else waits for this one short operation
      await db.exec("checkpoint");
      return { result: writeFolderTar(args.dir, args.file) };
    }
    case "close": {
      const open = db;
      db = null;
      if (open && typeof open.close === "function") await open.close();
      return {};
    }
    default:
      throw new Error(`Unknown books engine operation: ${op}`);
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    if (msg && msg.op === "abort") {
      abort = true;
      return;
    }
    chain = chain.then(async () => {
      try {
        const out = await handle(msg.op, msg.args || {});
        parentPort.postMessage({ id: msg.id, ok: true, result: out.result }, out.transfer || []);
      } catch (err) {
        parentPort.postMessage({ id: msg.id, ok: false, error: errorPayload(err) });
      }
    });
  });
}
