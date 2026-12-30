/**
 * Fix 292: the state of this window's requests to the main PC, for the "Reconnecting" bar. Pure store (no screen): `trackRequest` is called around every
 * request; a request that takes longer than SLOW_MS, or fails on the network, marks the connection as unhealthy until a request succeeds again.
 */
import { waitWhenSlow } from "@/lib/wait-note";

export const SLOW_MS = 10_000;

export type RequestHealth = { slow: boolean; failed: boolean };
let state: RequestHealth = { slow: false, failed: false };
let pending = 0;
let slowCount = 0;
const listeners = new Set<() => void>();

function set(next: RequestHealth) {
  if (next.slow === state.slow && next.failed === state.failed) return;
  state = next;
  for (const fn of listeners) fn();
}

export function getRequestHealth(): RequestHealth {
  return state;
}

export function subscribeRequestHealth(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** True while the connection looks bad: a request is slow or the last one failed on the network. */
export const connectionTrouble = (h: RequestHealth = state): boolean => h.slow || h.failed;

/** Call before a request; call the returned function with the outcome (true = the main PC answered, even with an error text). */
export function trackRequest(): (reached: boolean) => void {
  pending += 1;
  const answered = waitWhenSlow(); // Fix 872: "Please wait…" after 1.5 seconds
  let isSlow = false;
  const timer = setTimeout(() => {
    isSlow = true;
    slowCount += 1;
    set({ ...state, slow: true });
  }, SLOW_MS);
  let closed = false;
  return (reached) => {
    if (closed) return;
    closed = true;
    answered();
    clearTimeout(timer);
    pending -= 1;
    if (isSlow) slowCount -= 1;
    const slow = slowCount > 0;
    set({ slow, failed: reached ? false : true });
  };
}

/** For tests. */
export function resetRequestHealth() {
  pending = 0;
  slowCount = 0;
  state = { slow: false, failed: false };
  for (const fn of listeners) fn();
}
export const pendingRequests = () => pending;
