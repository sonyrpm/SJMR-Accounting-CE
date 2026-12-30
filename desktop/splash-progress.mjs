// Fix 244: honest progress for the opening (splash) window. Pure functions, no Electron here.
// The books server writes "[startup] ..." lines to books-startup.log while it opens the books (for example
// "[startup] books baseline 98 of 972"). The splash reads the lines of THIS start (everything after the log size
// seen before the server was started) and shows them, instead of a bar that only creeps with time.

/** @param {string} logText text of the startup log written by this start */
export function parseStartupProgress(logText) {
  const text = String(logText || "");
  let baseline = null;
  let started = false;
  let finished = false;
  for (const line of text.split(/\r?\n/)) {
    if (/\[startup\] books baseline start/.test(line)) { started = true; finished = false; baseline = null; continue; }
    const m = /\[startup\] books baseline (\d+) of (\d+)/.exec(line);
    if (m) { started = true; baseline = { done: Number(m[1]), total: Number(m[2]) }; continue; }
    if (/\[startup\] books baseline (done|stopped|partial|will repeat)/.test(line)) finished = true;
  }
  return {
    baselineRunning: started && !finished,
    baseline: started && !finished ? baseline : null,
    // Fix 848: PostgreSQL books say "books opened (native <database>, ...) 277ms"
    opened: /\[startup\] books opened (?:\(.*\) )?\d+ms/.test(text),
    prepared: /\[startup\] books prepared \d+ms/.test(text),
  };
}

/**
 * What the splash shows while the books open.
 * @param {{ elapsedMs: number, progress: ReturnType<typeof parseStartupProgress>, prev?: number }} input
 * @returns {{ percent: number, label: string }}
 */
export function splashStage({ elapsedMs, progress, prev = 0 }) {
  const secs = Math.max(0, Math.floor(Number(elapsedMs) / 1000));
  // time only moves the bar a little (40 to 75): the rest of the bar is real stages
  let percent = 40 + Math.min(35, Math.floor(Number(elapsedMs) / 800));
  let label = "Opening your books";
  const p = progress || {};
  if (p.baselineRunning) {
    const b = p.baseline;
    if (b && b.total > 0) {
      percent = Math.max(percent, 42 + Math.round((36 * Math.min(b.done, b.total)) / b.total));
      label = `Preparing the books for safe saving: ${Math.min(b.done, b.total)} of ${b.total}`;
    } else label = "Preparing the books for safe saving";
  }
  if (p.opened) { percent = Math.max(percent, 82); label = "Books opened, checking them"; }
  if (p.prepared) { percent = Math.max(percent, 88); label = "Books ready"; }
  if (secs >= 20) label += ` (still working, ${secs} s)`;
  if (secs >= 60) label += ". This is longer than usual: a large company or a slow disk. Please wait.";
  return { percent: Math.max(Number(prev) || 0, Math.min(90, percent)), label };
}

/** Fix 848: why the books did not open, written by run.mjs as its last line. null = it did not say. */
export function parseStartFailure(logText) {
  const all = [...String(logText || "").matchAll(/\[startup\] failed code=(\S+) message=(.*)/g)];
  const last = all[all.length - 1];
  return last ? { code: last[1] === "-" ? "" : last[1], message: last[2].trim() } : null;
}

/** Fix 848: the end of the log for the message box, without the lines that only say "still starting" (they hid the real error). */
export function usefulLogTail(logText, lines = 6, chars = 700) {
  return String(logText || "").split(/\r?\n/).filter((l) => l.trim() && !/still starting|^\s+at /.test(l)).slice(-lines).join("\n").slice(-chars);
}
