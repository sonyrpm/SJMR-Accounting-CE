// Fix 244: the opening (splash) window follows the books server's own start-up lines.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseStartupProgress, splashStage } from "./splash-progress.mjs";

const LOG = [
  "[startup] books baseline start",
  "[startup] books baseline 1 of 972",
  "[startup] books baseline 486 of 972",
].join("\n");

test("parse: running baseline gives done and total", () => {
  const p = parseStartupProgress(LOG);
  assert.equal(p.baselineRunning, true);
  assert.deepEqual(p.baseline, { done: 486, total: 972 });
  assert.equal(p.opened, false);
});

test("parse: a finished baseline, opened and prepared lines", () => {
  const p = parseStartupProgress(`${LOG}\n[startup] books baseline done flushed=972\n[startup] books opened 7595ms\n[startup] books prepared 120ms`);
  assert.equal(p.baselineRunning, false);
  assert.equal(p.baseline, null);
  assert.equal(p.opened, true);
  assert.equal(p.prepared, true);
});

test("parse: a new baseline start after an older finished one counts again; empty text is safe", () => {
  const p = parseStartupProgress("[startup] books baseline done flushed=5\n[startup] books baseline start\n[startup] books baseline 3 of 10");
  assert.deepEqual(p.baseline, { done: 3, total: 10 });
  const e = parseStartupProgress("");
  assert.equal(e.baselineRunning, false);
  assert.equal(e.opened, false);
});

test("stage: real baseline numbers move the bar and show in the text", () => {
  const half = splashStage({ elapsedMs: 3000, progress: parseStartupProgress(LOG) });
  assert.match(half.label, /Preparing the books for safe saving: 486 of 972/);
  assert.equal(half.percent, 60);
  const start = splashStage({ elapsedMs: 1000, progress: parseStartupProgress("[startup] books baseline start\n[startup] books baseline 1 of 972") });
  assert.ok(start.percent < half.percent);
});

test("stage: time alone never passes 75, real stages take it further, and the bar never goes back", () => {
  const idle = splashStage({ elapsedMs: 10 * 60 * 1000, progress: parseStartupProgress("") });
  assert.equal(idle.percent, 75);
  const opened = splashStage({ elapsedMs: 5000, progress: parseStartupProgress("[startup] books opened 4000ms") });
  assert.equal(opened.percent, 82);
  const ready = splashStage({ elapsedMs: 5000, progress: parseStartupProgress("[startup] books opened 4000ms\n[startup] books prepared 90ms") });
  assert.equal(ready.percent, 88);
  const back = splashStage({ elapsedMs: 1000, progress: parseStartupProgress(""), prev: 80 });
  assert.equal(back.percent, 80);
});

test("stage: a slow start says so (20 s and 60 s)", () => {
  assert.doesNotMatch(splashStage({ elapsedMs: 19000, progress: {} }).label, /still working/);
  assert.match(splashStage({ elapsedMs: 25000, progress: {} }).label, /still working, 25 s/);
  assert.match(splashStage({ elapsedMs: 65000, progress: {} }).label, /longer than usual/);
});

test("wiring: electron-main reads the log of THIS start and the module is packed", () => {
  const main = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
  assert.match(main, /splash-progress\.mjs/);
  assert.match(main, /logOffsetAtStart = fs\.statSync\(startupLogPath\)\.size/);
  assert.match(main, /splashProgress\.splashStage\(/);
  for (const f of ["../scripts/pack-windows.mjs", "../scripts/pack-electron.mjs"]) {
    assert.match(fs.readFileSync(new URL(f, import.meta.url), "utf8"), /\["splash-progress\.mjs", "splash-progress\.mjs"\]/);
  }
});
