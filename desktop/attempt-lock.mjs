/** Same rules as src/lib/attempt-lock.ts. Kept here so the desktop process does not import the app bundle. */
export const FAIL_LIMIT = 5;
export const LOCK_MS = 10 * 60 * 1000;
export const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

export function emptyAttempt() {
  return { n: 0, until: 0, started: 0 };
}

export function attemptLocked(state, now = Date.now()) {
  return Number(state?.until || 0) > now;
}

export function noteAttempt(state, now = Date.now(), limit = FAIL_LIMIT) {
  const cur = state || emptyAttempt();
  if (cur.until > now) {
    return { n: cur.n, until: cur.until, started: cur.started || now, locked: true };
  }
  let n = Number(cur.n) || 0;
  let started = Number(cur.started) || 0;
  if (cur.until && cur.until <= now) {
    n = 0;
    started = 0;
  }
  if (!started || now - started > ATTEMPT_WINDOW_MS) {
    n = 0;
    started = now;
  }
  n += 1;
  const until = n >= limit ? now + LOCK_MS : 0;
  return { n, until, started, locked: until > now };
}
