// The elevated steps (convert, create-db, switch-back ...) run in a hidden administrator window, so their own words were lost and the screen
// could only say "(code 20)". Each step now also appends its plain [native-setup] lines (they never hold a password) to books\native\cli.log,
// and the program reads the lines written after its own mark to show the real reason. The log is only written where books\native already
// exists (so nothing is created by a test or by a step that runs before the database is set up). It is trimmed when it passes 256 KB.
import fs from "node:fs";
import path from "node:path";
import { nativeDir } from "./native-cluster-config.mjs";

export const CLI_LOG = "cli.log";
const MAX_BYTES = 256 * 1024;
const KEEP_BYTES = 96 * 1024;

export const cliLogPath = (root) => path.join(nativeDir(root), CLI_LOG);

/** Appends one line (time + text). Never throws; does nothing when books\native does not exist yet. */
export function appendCliLog(root, text, { create = false } = {}) {
  try {
    const dir = nativeDir(root);
    // A step that sets PostgreSQL up on a fresh PC has no books\native folder yet and still must leave its reason (a test PC, 2026-11-04: "(code 20)" and no log).
    if (!fs.existsSync(dir)) { if (!create) return; fs.mkdirSync(dir, { recursive: true }); }
    const file = cliLogPath(root);
    try {
      if (fs.statSync(file).size > MAX_BYTES) {
        const buf = fs.readFileSync(file);
        fs.writeFileSync(file, buf.subarray(buf.length - KEEP_BYTES));
      }
    } catch { /* no file yet */ }
    fs.appendFileSync(file, `${new Date().toISOString()} ${String(text).replace(/[\r\n]+/g, " ").slice(0, 600)}\n`);
  } catch { /* the console line is enough */ }
}

/** The size of the log now: the program asks before it starts a step and reads only what the step wrote. */
export function cliLogMark(root) {
  try { return fs.statSync(cliLogPath(root)).size; } catch { return 0; }
}

/** The newest "FAILED step=... reason" line written after `mark`: { step, text } or null. */
export function cliFailureReason(root, mark = 0) {
  try {
    const file = cliLogPath(root);
    const size = fs.statSync(file).size;
    const from = size < mark ? 0 : mark; // the file was trimmed meanwhile
    const fd = fs.openSync(file, "r");
    let text = "";
    try {
      const len = size - from;
      const buf = Buffer.alloc(Math.min(len, 64 * 1024));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
    let found = null;
    for (const line of text.split(/\r?\n/)) {
      const m = /\[native-setup\] FAILED step=(\S+)\s+(.*)$/.exec(line);
      if (m) found = { step: m[1], text: m[2].replace(/\s+/g, " ").trim().slice(0, 300) };
    }
    return found && found.text ? found : null;
  } catch { return null; }
}

// ---------- progress of a running elevated step (the lock bar of the Companies screen) ----------
// Each elevated step writes "[native-setup] <what it is doing now>" lines (some with "[N s]"). The program reads the lines written after its own
// mark and turns the newest known line into a position and a plain label. The positions are taken from real Windows runs (Hyper-V, 2026-11-04):
// the share of the total time each part took. A step without lines (go back, create company) has no percentage: the bar then shows stripes.
const TABLES = {
  "install-package": [
    [/checking the package file/, 0, "Checking the package"],
    [/checking every file/, 0.5, "Checking every file"],
    [/installing the Microsoft Visual C\+\+ runtime/, 0.6, "Installing the Microsoft Visual C++ runtime"],
    [/setting up the PostgreSQL database service|step initdb/, 0.72, "Creating the database"],
    [/step config/, 0.85, "Configuring the database"],
    [/step program-files/, 0.87, "Protecting the program files"],
    [/step service\b(?!-)/, 0.96, "Starting the database service"],
    [/cluster ready/, 0.99, "Almost done"],
    [/OK install-package/, 1, "Done"],
  ],
  "update-package": [
    [/checking the package file/, 0, "Checking the package"],
    [/checking every file/, 0.62, "Checking every file"],
    [/installing the Microsoft Visual C\+\+ runtime/, 0.7, "Installing the Microsoft Visual C++ runtime"],
    [/stopping the database service/, 0.72, "Stopping the database service"],
    [/step program-files/, 0.78, "Protecting the program files"],
    [/step service\b(?!-)|waiting for the updated database/, 0.95, "Starting the updated database"],
    [/going back to the previous PostgreSQL files/, 0.5, "The new version did not start: putting the previous version back"],
    [/PostgreSQL updated from|OK update-package/, 1, "Done"],
  ],
  // Move: measured on a real PC (small company): preflight 36 s, freeze 4 s, safety copy 279 s, export 2 s, load 22 s, then verify and publish.
  convert: [
    [/an earlier move did not finish/, 0.01, "Undoing an earlier unfinished move"],
    [/step preflight/, 0.01, "Checking the books"],
    [/step freeze/, 0.09, "Pausing saves"],
    [/step safety-copy/, 0.1, "Making a safety copy (this is the longest part)"],
    [/step export/, 0.83, "Reading the books"],
    [/step load/, 0.84, "Copying the books to PostgreSQL"],
    [/step verify/, 0.92, "Checking every table"],
    [/step publish/, 0.96, "Switching the company"],
    [/step unfreeze/, 0.98, "Finishing"],
    [/OK convert/, 1, "Done"],
  ],
};

/**
 * { fraction, label, since, next } from the elevated step's own lines: the newest known line. `since` is its time stamp and `next` the position of the
 * following step, so a long step (the safety copy takes minutes) can move slowly towards it instead of standing still.
 */
export function progressFromLines(kind, lines = []) {
  const table = TABLES[kind];
  let best = { fraction: null, label: "", since: null, next: null };
  if (!table) return best;
  for (const line of lines) {
    const text = String(line);
    if (!/\[native-setup\]/.test(text)) continue;
    const when = Date.parse(text.split(/\s+/)[0]);
    for (let i = 0; i < table.length; i++) {
      const [re, fraction, label] = table[i];
      if (re.test(text.replace(/^\S+\s+/, ""))) best = { fraction, label, since: Number.isFinite(when) ? when : null, next: table[i + 1] ? table[i + 1][1] : null };
    }
  }
  return best;
}

/** The position with a slow creep inside the current step: at most 90% of the way to the next step, approached with a time constant of 90 s. */
export function withCreep(p, now = Date.now()) {
  if (p.fraction === null || p.since === null || p.next === null || p.next <= p.fraction) return { fraction: p.fraction, label: p.label };
  const elapsed = Math.max(0, now - p.since) / 1000;
  const gap = p.next - p.fraction;
  return { fraction: p.fraction + gap * 0.9 * (1 - Math.exp(-elapsed / 90)), label: p.label };
}

/** What the running step has done so far, read from the log after `mark`. */
export function readNativeProgress(root, kind, mark = 0, now = Date.now()) {
  try {
    const file = cliLogPath(root);
    const size = fs.statSync(file).size;
    const from = size < mark ? 0 : mark;
    const fd = fs.openSync(file, "r");
    let text = "";
    try {
      const buf = Buffer.alloc(Math.min(size - from, 64 * 1024));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
    return withCreep(progressFromLines(kind, text.split(/\r?\n/)), now);
  } catch { return { fraction: null, label: "" }; }
}
