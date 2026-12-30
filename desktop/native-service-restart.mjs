// Open item 53: "Restart database service" button of the start-up message. Run elevated by native-cluster-cli.mjs (restart-service).
// Stops the SJMR-PostgreSQL service when it is not stopped, starts it, and waits until it runs. Only the fixed service name is used;
// nothing from the user or from a folder name reaches a command.
import { SERVICE_NAME, parseScQuery } from "./native-service-state.mjs";

const ALREADY_RUNNING = 1056; // ERROR_SERVICE_ALREADY_RUNNING
const NOT_ACTIVE = 1062; // ERROR_SERVICE_NOT_ACTIVE

/**
 * run(file, args) -> Promise<{ code: number, out: string }>; sleep(ms); now().
 * Returns { ok: true } or { ok: false, step, error } (plain words).
 */
export async function restartPgService({ run, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, log = () => {}, stopWaitMs = 60_000, startWaitMs = 90_000, pollMs = 1000 } = {}) {
  const stateNow = async () => {
    const r = await run("sc.exe", ["query", SERVICE_NAME]);
    return parseScQuery(`${r.out || ""}\n${r.code}`);
  };
  const waitFor = async (wanted, limitMs) => {
    const until = now() + limitMs;
    for (;;) {
      const s = await stateNow();
      if (wanted.includes(s)) return s;
      if (now() >= until) return s;
      await sleep(pollMs);
    }
  };
  const first = await stateNow();
  if (first === "absent") return { ok: false, step: "find", error: "The SJMR database service is not installed on this PC." };
  if (first === "unknown") return { ok: false, step: "find", error: "The state of the SJMR database service could not be read." };
  if (first !== "stopped") {
    log("stopping the database service");
    const st = await run("sc.exe", ["stop", SERVICE_NAME]);
    if (st.code !== 0 && st.code !== NOT_ACTIVE) log(`sc stop answered ${st.code}`);
    const after = await waitFor(["stopped"], stopWaitMs);
    if (after !== "stopped") return { ok: false, step: "stop", error: "The database service did not stop in time. Restart the PC, then open SJMR Accounting again." };
  }
  log("starting the database service");
  const start = await run("sc.exe", ["start", SERVICE_NAME]);
  if (start.code !== 0 && start.code !== ALREADY_RUNNING) return { ok: false, step: "start", error: `The database service could not be started (Windows code ${start.code}). Restart the PC, then open SJMR Accounting again.` };
  const last = await waitFor(["running"], startWaitMs);
  if (last !== "running") return { ok: false, step: "start", error: "The database service did not reach the running state in time. Restart the PC, then open SJMR Accounting again." };
  return { ok: true };
}

/** Stops the database service and waits until it is stopped (already stopped or absent counts as stopped). { ok } or { ok: false, error }. */
export async function stopPgService({ run, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, stopWaitMs = 90_000, pollMs = 1000 } = {}) {
  const stateNow = async () => { const r = await run("sc.exe", ["query", SERVICE_NAME]); return parseScQuery(`${r.out || ""}\n${r.code}`); };
  const first = await stateNow();
  if (first === "absent" || first === "stopped") return { ok: true };
  if (first === "unknown") return { ok: false, error: "The state of the SJMR database service could not be read." };
  const st = await run("sc.exe", ["stop", SERVICE_NAME]);
  if (st.code !== 0 && st.code !== NOT_ACTIVE) { /* the wait below decides */ }
  const until = now() + stopWaitMs;
  for (;;) {
    const s = await stateNow();
    if (s === "stopped" || s === "absent") return { ok: true };
    if (now() >= until) return { ok: false, error: "The database service did not stop in time." };
    await sleep(pollMs);
  }
}

/** Waits until the database service runs (it was just started by the setup). { ok } or { ok: false, error }. */
export async function waitPgRunning({ run, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, waitMs = 120_000, pollMs = 1000 } = {}) {
  const until = now() + waitMs;
  for (;;) {
    const r = await run("sc.exe", ["query", SERVICE_NAME]);
    if (parseScQuery(`${r.out || ""}\n${r.code}`) === "running") return { ok: true };
    if (now() >= until) return { ok: false, error: "The database service did not reach the running state in time." };
    await sleep(pollMs);
  }
}

/** Real runner for sc.exe (Windows). */
export async function runSc(file, args) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: `${stdout || ""}\n${stderr || ""}` });
    });
  });
}
