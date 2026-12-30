import { beginOperation, getOperation } from "@/lib/db-operation";
import { nativeProgressRequest } from "@/lib/companies";

/**
 * Every elevated PostgreSQL operation (install, update, move a company, go back to PGlite) locks the window and shows how far it is, the same
 * way the backup and restore operations do. The main PC knows which one is running and reads its position from the step's own log lines
 * (`/__desktop/native-progress`). Two parts:
 *  - runNativeOperation: the card that starts the operation wraps its request in it; the bar follows the real position while the request runs.
 *  - startNativeWatcher: every window of the main PC asks every few seconds; when an operation is running that this window did not start
 *    (the page was left and entered again, or another window started it) the window locks too and ends when the operation ends.
 * When an operation ends, "sjmr-native-changed" tells the cards on the screen to read their state again (no leaving the page to refresh).
 */
export const NATIVE_CHANGED = "sjmr-native-changed";
export const announceNativeChanged = () => { if (typeof window !== "undefined") window.dispatchEvent(new Event(NATIVE_CHANGED)); };
export function onNativeChanged(fn: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(NATIVE_CHANGED, fn);
  return () => window.removeEventListener(NATIVE_CHANGED, fn);
}

const POLL_MS = 1500;
const WATCH_MS = 4000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs `fn` (the request that takes minutes) with the window locked and the bar following the real position. `failedOf` turns an answer into a failure text. */
export async function runNativeOperation<T>(meta: { title: string; steps?: string[] }, fn: () => Promise<T>, failedOf?: (result: T) => string): Promise<T> {
  const op = beginOperation({ title: meta.title, steps: meta.steps });
  op.start();
  let stop = false;
  void (async () => {
    while (!stop) {
      await sleep(POLL_MS);
      if (stop) break;
      const p = await nativeProgressRequest();
      if (p && p.active) op.progress(typeof p.fraction === "number" ? p.fraction : null, p.label || undefined);
    }
  })();
  try {
    const result = await fn();
    const bad = failedOf ? failedOf(result) : "";
    if (bad) op.fail(bad, false);
    else op.done();
    return result;
  } catch (err) {
    op.fail(err instanceof Error ? err.message : "The operation failed.", null);
    throw err;
  } finally { stop = true; announceNativeChanged(); }
}

let watching = false;
/** Starts once per window. Stops by itself when this window is not the main PC's (the answer is then "not allowed"). */
export function startNativeWatcher(): () => void {
  if (typeof window === "undefined" || watching) return () => undefined;
  watching = true;
  let alive = true;
  void (async () => {
    let refused = 0;
    while (alive) {
      await sleep(WATCH_MS);
      if (!alive) break;
      if (getOperation().phase !== "idle") continue; // this window already has an operation on screen
      const p = await nativeProgressRequest();
      if (p === null) { refused += 1; if (refused >= 2) break; continue; }
      refused = 0;
      if (!p.active) continue;
      let op;
      try { op = beginOperation({ title: p.title || "A database operation is running" }); } catch { continue; }
      op.start();
      if (typeof p.fraction === "number") op.progress(p.fraction, p.label || undefined);
      let ended: Awaited<ReturnType<typeof nativeProgressRequest>>;
      for (;;) {
        await sleep(POLL_MS);
        const q = await nativeProgressRequest();
        if (q === null || !q.active) { ended = q; break; }
        op.progress(typeof q.fraction === "number" ? q.fraction : null, q.label || undefined);
      }
      // the main PC keeps how the operation ended for a while: a failure says why, so it cannot be missed
      if (ended?.last && !ended.last.ok) op.fail(ended.last.error || "The operation did not finish. The books were not changed.", false);
      else op.done("Finished. The screen was updated.");
      announceNativeChanged();
    }
    watching = false;
  })();
  return () => { alive = false; watching = false; };
}
