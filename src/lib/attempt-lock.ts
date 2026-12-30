/** Failed-attempt window. Not the Hi-Sec PIN lock and not the branding lock. */
export const FAIL_LIMIT = 5;
export const LOCK_MS = 10 * 60 * 1000;
export const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

export type AttemptState = {
  n: number;
  until: number;
  started: number;
};

export function emptyAttempt(): AttemptState {
  return { n: 0, until: 0, started: 0 };
}

export function attemptLocked(state: AttemptState | null | undefined, now = Date.now()) {
  return Number(state?.until || 0) > now;
}

/**
 * Count a failure. Attempts accumulate inside the window.
 * A lock lasts LOCK_MS and does not grow if more failures arrive while locked.
 * The count resets only after a successful clear, after the lock expires, or after the window expires.
 */
export function noteAttempt(state: AttemptState | null | undefined, now = Date.now(), limit = FAIL_LIMIT): AttemptState & { locked: boolean } {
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
