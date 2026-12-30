// Open item 53: what the window does while the books do not answer yet. Pure rules; electron-main.cjs reads the service state
// with `sc query SJMR-PostgreSQL` and asks this module how long to wait and what to say.

export const SERVICE_NAME = "SJMR-PostgreSQL";
/** Windows starts a delayed-automatic service a few minutes after boot: within this time a stopped service is only late. */
export const BOOT_WINDOW_SEC = 600;
export const OLD_LIMIT_MS = 120_000;
export const SERVICE_LIMIT_MS = 300_000;
export const STOPPED_LATE_LIMIT_MS = 60_000;

/** `sc query` text -> running | start_pending | stopped | stop_pending | other | absent | unknown. */
export function parseScQuery(text) {
  const t = String(text || "");
  if (/\b1060\b|does not exist as an installed service/i.test(t)) return "absent";
  const m = t.match(/STATE\s*:\s*\d+\s+([A-Z_]+)/i);
  if (!m) return "unknown";
  switch (m[1].toUpperCase()) {
    case "RUNNING": return "running";
    case "START_PENDING": return "start_pending";
    case "STOPPED": return "stopped";
    case "STOP_PENDING": return "stop_pending";
    default: return "other";
  }
}

export const STOPPED_MESSAGE = "The SJMR database service is stopped. Restart the PC, or start the service SJMR-PostgreSQL in Windows Services, then open SJMR Accounting again.";

/** state: parseScQuery result; uptimeSec: seconds since Windows booted; waitedMs: time the window has waited for the books. */
export function waitDecision({ state, uptimeSec, waitedMs }) {
  let limitMs = OLD_LIMIT_MS;
  let note = "";
  let finalMessage = "";
  if (state === "running") {
    // Fix 848: it runs, so it is not "still starting": the books themselves need longer
    limitMs = SERVICE_LIMIT_MS;
    note = "The database is running. Your books are still opening";
  } else if (state === "start_pending") {
    limitMs = SERVICE_LIMIT_MS;
    note = "The database service is still starting";
  } else if (state === "stopped") {
    if (Number(uptimeSec) < BOOT_WINDOW_SEC) {
      limitMs = SERVICE_LIMIT_MS;
      note = "Windows is still starting the database service";
    } else {
      limitMs = STOPPED_LATE_LIMIT_MS;
      note = "The database service is stopped";
      finalMessage = STOPPED_MESSAGE;
    }
  }
  return { keepWaiting: Number(waitedMs) < limitMs, limitMs, note, finalMessage };
}
