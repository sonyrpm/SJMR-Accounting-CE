// Fix 848: a start that fails ends at once with the real reason (before: 5 minutes at 75%, the reason hidden, and the next start blocked).
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseStartFailure, parseStartupProgress, usefulLogTail } from "./splash-progress.mjs";
import { startPorts } from "./instance-lock.mjs";
import { waitDecision } from "./native-service-state.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");

test("Fix 848: the window reads the real reason and the PostgreSQL line", () => {
  const log = ["[startup] old", "[t] start failed: error: must be owner of view x", "    at client.js:1", "[startup] failed code=42501 message=must be owner of view x", ...[25, 35, 45, 55, 66, 76].map((s) => `[t] books service still starting (${s}s, database service running)`)].join("\n");
  assert.deepEqual(parseStartFailure(log), { code: "42501", message: "must be owner of view x" });
  assert.equal(parseStartFailure("[startup] books opened 5ms"), null);
  assert.equal(parseStartFailure("[startup] failed code=- message=Plain words").code, "");
  assert.match(usefulLogTail(log), /must be owner/); assert.doesNotMatch(usefulLogTail(log), /still starting|client\.js/);
  assert.equal(parseStartupProgress("[startup] books opened (native sjmr_c_1, generation 1, native-live) 277ms").opened, true);
  assert.equal(parseStartupProgress("[startup] books opened 277ms").opened, true);
  assert.match(waitDecision({ state: "running", uptimeSec: 900, waitedMs: 1 }).note, /database is running/);
  const ports = startPorts(18765); assert.equal(ports[0], 18765); assert.deepEqual(ports.slice(11), [18776, 19765, 28765, 38765]);
  assert.deepEqual(startPorts(60000).slice(12), [61000]);
});

/** The real run.mjs in a program folder of its own (no page bundle is needed to open books). */
function program() {
  // its own temp folder: the instance lock is one file per temp folder, so another SJMR (or test) on this PC cannot disturb it
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix848-"));
  const root = path.join(base, "app");
  fs.mkdirSync(root);
  for (const f of fs.readdirSync(here)) if (/\.(mjs|cjs|json)$/.test(f) && !/\.test\.mjs$/.test(f)) fs.copyFileSync(path.join(here, f), path.join(root, f));
  fs.cpSync(path.join(repo, "migrations"), path.join(root, "migrations"), { recursive: true });
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(root, "node_modules"), "junction");
  fs.mkdirSync(path.join(root, "static")); fs.mkdirSync(path.join(root, "functions", "__server.func"), { recursive: true });
  fs.writeFileSync(path.join(root, "static", "sjmr-desktop.json"), JSON.stringify({ installed: true, name: "SJMR Accounting" }));
  fs.writeFileSync(path.join(root, "functions", "__server.func", "index.mjs"), "export default { fetch: async () => new Response('ok') };");
  return root;
}
function start(root, port) {
  const env = { ...process.env, SJMR_PORT: String(port), SJMR_HOST_OPEN_TOKEN: "t", SJMR_NO_BROWSER: "1", TMPDIR: path.dirname(root), NODE_TEST_CONTEXT: "child" };
  const child = spawn(process.execPath, ["run.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const state = { child, log: "", exit: null };
  child.stdout.on("data", (d) => { state.log += d; }); child.stderr.on("data", (d) => { state.log += d; });
  child.on("exit", (code) => { state.exit = code; });
  return state;
}
const until = async (test_, ms = 40_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (test_()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

test("Fix 848: run.mjs ends with code 5 and says why; the next start is not blocked and takes another port when the first is taken", { timeout: 110_000, skip: process.platform === "win32" ? "the lock is one per Windows PC" : false }, async () => {
  const root = program();
  const bad = path.join(root, "migrations", "9999_broken.sql");
  const taken = net.createServer();
  let run = null;
  try {
    await new Promise((r) => taken.listen(0, "127.0.0.1", r));
    const port = taken.address().port;
    fs.writeFileSync(bad, "alter table no_such_table_848 add column x text;");
    run = start(root, port);
    assert.ok(await until(() => run.exit !== null), `ended by itself: ${run.log.slice(-600)}`);
    assert.equal(run.exit, 5);
    assert.match(parseStartFailure(run.log).message, /no_such_table_848/);
    assert.equal(fs.existsSync(path.join(root, "server.pid")), false);
    fs.rmSync(bad);
    run = start(root, port);
    assert.ok(await until(() => fs.existsSync(path.join(root, "server.ready")) || run.exit !== null), run.log.slice(-600));
    assert.equal(run.exit, null, run.log.slice(-600));
    assert.notEqual(fs.readFileSync(path.join(root, "server.ready"), "utf8"), String(port));
    assert.match(run.log, new RegExp(`port ${port} cannot be used \\(EADDRINUSE\\)`));
    assert.equal(fs.readFileSync(path.join(root, "server.pid"), "utf8"), String(run.child.pid));
  } finally {
    if (run && run.exit === null) { run.child.kill("SIGTERM"); if (!(await until(() => run.exit !== null, 8000))) run.child.kill("SIGKILL"); }
    taken.close();
    fs.rmSync(path.dirname(root), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("Fix 848: wiring: reserved ports, the message box, the stuck process", () => {
  const run = fs.readFileSync(path.join(here, "run.mjs"), "utf8"), main = fs.readFileSync(path.join(here, "electron-main.cjs"), "utf8");
  assert.match(run, /err\.code !== "EADDRINUSE" && err\.code !== "EACCES"/);
  assert.ok(run.indexOf("fs.writeFileSync(pidFile") < run.indexOf("await initBooks(dataRoot)"), "the process number is known before the books open");
  assert.match(main, /parseStartFailure\(startText\)/); assert.match(main, /"Try again"/);
  assert.match(main, /if \(spawned \|\| \(await instanceLockHeld\(\)\)\) await stopBooksServer\(\)/);
});
