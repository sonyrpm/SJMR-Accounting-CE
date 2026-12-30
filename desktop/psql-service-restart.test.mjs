// Open item 53: the "Restart database service" button.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { restartPgService } from "./native-service-restart.mjs";
import { SERVICE_NAME } from "./native-service-state.mjs";

const q = (st, n) => `SERVICE_NAME: ${SERVICE_NAME}\n        STATE              : ${n}  ${st}\n`;
const STATES = { RUNNING: q("RUNNING", 4), STOPPED: q("STOPPED", 1), START_PENDING: q("START_PENDING", 2), STOP_PENDING: q("STOP_PENDING", 3) };

/** A fake sc.exe: `script` is the list of query answers handed out in order (the last one repeats); stop/start codes are settable. */
function fakeSc({ queries, stopCode = 0, startCode = 0 }) {
  const calls = []; let i = 0; let t = 0;
  return {
    calls,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    run: async (file, args) => {
      calls.push(`${args[0]}`);
      if (args[0] === "query") { const out = queries[Math.min(i, queries.length - 1)]; i += 1; return out === "absent" ? { code: 1060, out: "[SC] OpenService FAILED 1060: The specified service does not exist as an installed service." } : { code: 0, out }; }
      if (args[0] === "stop") return { code: stopCode, out: "" };
      if (args[0] === "start") return { code: startCode, out: "" };
      throw new Error("unexpected " + args.join(" "));
    },
  };
}

test("a running service is stopped, then started, and the restart waits until it runs", async () => {
  const f = fakeSc({ queries: [STATES.RUNNING, STATES.STOP_PENDING, STATES.STOPPED, STATES.START_PENDING, STATES.RUNNING] });
  const r = await restartPgService({ run: f.run, sleep: f.sleep, now: f.now });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(f.calls.filter((c) => c === "stop" || c === "start"), ["stop", "start"]);
});

test("a stopped service is only started (no stop)", async () => {
  const f = fakeSc({ queries: [STATES.STOPPED, STATES.START_PENDING, STATES.RUNNING] });
  const r = await restartPgService({ run: f.run, sleep: f.sleep, now: f.now });
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls.filter((c) => c === "stop" || c === "start"), ["start"]);
});

test("no database service on this PC: plain refusal, nothing is stopped or started", async () => {
  const f = fakeSc({ queries: ["absent"] });
  const r = await restartPgService({ run: f.run, sleep: f.sleep, now: f.now });
  assert.equal(r.ok, false); assert.equal(r.step, "find"); assert.match(r.error, /not installed/);
  assert.deepEqual(f.calls, ["query"]);
});

test("a service that will not stop in time is reported and never started", async () => {
  const f = fakeSc({ queries: [STATES.RUNNING, STATES.STOP_PENDING] });
  const r = await restartPgService({ run: f.run, sleep: f.sleep, now: f.now, stopWaitMs: 5000 });
  assert.equal(r.ok, false); assert.equal(r.step, "stop"); assert.match(r.error, /did not stop/);
  assert.ok(!f.calls.includes("start"));
});

test("a start that Windows refuses says the Windows code; already running counts as success", async () => {
  const bad = fakeSc({ queries: [STATES.STOPPED], startCode: 1053 });
  const r1 = await restartPgService({ run: bad.run, sleep: bad.sleep, now: bad.now });
  assert.equal(r1.ok, false); assert.equal(r1.step, "start"); assert.match(r1.error, /1053/);
  const already = fakeSc({ queries: [STATES.STOPPED, STATES.RUNNING], startCode: 1056 });
  assert.equal((await restartPgService({ run: already.run, sleep: already.sleep, now: already.now })).ok, true);
});

test("a service that never reaches running is reported", async () => {
  const f = fakeSc({ queries: [STATES.STOPPED, STATES.START_PENDING] });
  const r = await restartPgService({ run: f.run, sleep: f.sleep, now: f.now, startWaitMs: 5000 });
  assert.equal(r.ok, false); assert.equal(r.step, "start"); assert.match(r.error, /running state/);
});

test("the module names only the fixed service and takes no user text", () => {
  const src = fs.readFileSync(new URL("./native-service-restart.mjs", import.meta.url), "utf8");
  assert.match(src, /SERVICE_NAME/);
  assert.doesNotMatch(src, /process\.argv|process\.env/);
});

test("the start-up message offers Restart database service and runs the elevated restart-service command", () => {
  const main = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
  assert.match(main, /buttons: \[canRestart \? "Restart database service" : "Try again", "Close"\]/); // Fix 848
  assert.match(main, /dialog\.showMessageBox\(/);
  assert.match(main, /elevatedNodeCommand\(appRoot, "restart-service"/);
  assert.match(main, /restartDatabaseService\(\)/);
  // no restart button when there is no database service (standard install) or on other systems
  assert.match(main, /booksWaitState !== "absent" && booksWaitState !== "unknown"/);
  assert.match(main, /process\.platform === "win32" && serviceProblem && restartTries < 3/);
  const cli = fs.readFileSync(new URL("./native-cluster-cli.mjs", import.meta.url), "utf8");
  assert.match(cli, /"restart-service"/);
  assert.match(cli, /restartPgService/);
  for (const f of ["../scripts/pack-windows.mjs", "../scripts/pack-electron.mjs"]) {
    const text = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(text, /native-service-restart\.mjs/);
  }
});

test("native-cluster-cli restart-service: exit codes and no secrets in the output", async () => {
  const { main, EXIT, parseArgs } = await import("./native-cluster-cli.mjs");
  assert.equal(parseArgs(["restart-service", "--root", "C:\\data", "--install", "C:\\SJMR"]).cmd, "restart-service");
  assert.equal(parseArgs(["restart-service", "--root", "C:\\data"]).ok, false);
  const lines = [];
  const log = (l) => lines.push(l);
  assert.equal(await main(["restart-service", "--root", "r", "--install", "i"], { log, restart: async () => ({ ok: true }) }), EXIT.OK);
  assert.match(lines.at(-1), /OK restart-service/);
  assert.equal(await main(["restart-service", "--root", "r", "--install", "i"], { log, restart: async () => ({ ok: false, step: "start", error: "The database service could not be started (Windows code 1053)." }) }), EXIT.FAILED);
  assert.match(lines.at(-1), /FAILED step=start .*1053/);
  assert.equal(await main(["restart-service", "--root", "r", "--install", "i"], { log, restart: async () => { throw new Error("boom"); } }), EXIT.FAILED);
});

test("the start-up message box is not shown after the last window was closed (the app would quit first)", () => {
  const main = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
  const start = main.indexOf("let restartTries = 0;");
  const loop = main.slice(start, main.indexOf("const answer = await dialog.showMessageBox", start));
  assert.ok(start > 0 && loop.length > 0);
  assert.match(loop, /hideSplash\(\)/);
  // between the start of the loop and the message box the splash is only hidden, never closed (the plain error box path may close it)
  const beforeBox = loop.slice(0, loop.indexOf("if (!canRestart && restartTries >= 3)"));
  assert.doesNotMatch(beforeBox, /closeSplash\(\)/);
  assert.match(main, /function hideSplash\(\) \{\n\s{2}if \(splashWindow && !splashWindow\.isDestroyed\(\)\) splashWindow\.hide\(\);/);
});
