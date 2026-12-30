// Open item 53: the PostgreSQL service (delayed automatic start) can start two to four minutes after Windows boots. A books
// process that is started in that time must wait for the service, not fail once and sit there doing nothing.
// This helper repeats the open of the native books only while the database service is not reachable (code NATIVE_UNAVAILABLE).
// Every other error (missing database, other cluster, unsafe saves) stays an immediate error.

export const NATIVE_WAIT_DEFAULT_MS = 300_000;
const NATIVE_WAIT_MAX_MS = 3_600_000;

/** How long the books wait for the database service. SJMR_NATIVE_WAIT_MS overrides; node test runs do not wait unless told to. */
export function nativeWaitMs(env = process.env) {
  const raw = env.SJMR_NATIVE_WAIT_MS;
  if (raw !== undefined && String(raw).trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.min(n, NATIVE_WAIT_MAX_MS);
  }
  return env.NODE_TEST_CONTEXT ? 0 : NATIVE_WAIT_DEFAULT_MS;
}

/**
 * open(tryNumber) opens the books and cleans up after itself when it fails. Returns what open returns.
 * Gives up with the ORIGINAL error once the next try would pass maxMs.
 */
export async function waitForNativeOpen(open, {
  maxMs = nativeWaitMs(),
  delayMs = 3000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
} = {}) {
  const started = now();
  let lastLog = -Infinity;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await open(attempt);
    } catch (err) {
      const waited = now() - started;
      if (!err || err.code !== "NATIVE_UNAVAILABLE" || waited + delayMs > maxMs) throw err;
      if (waited - lastLog >= 10_000) {
        lastLog = waited;
        log(`[books] database service still starting (${Math.round(waited / 1000)}s), trying again`);
      }
      await sleep(delayMs);
    }
  }
}
