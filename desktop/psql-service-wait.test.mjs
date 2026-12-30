// Open item 53: the books wait for the delayed-start PostgreSQL service instead of failing once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { waitForNativeOpen, nativeWaitMs, NATIVE_WAIT_DEFAULT_MS } from "./native-wait.mjs";
import { parseScQuery, waitDecision, STOPPED_MESSAGE, BOOT_WINDOW_SEC, SERVICE_LIMIT_MS, OLD_LIMIT_MS, STOPPED_LATE_LIMIT_MS } from "./native-service-state.mjs";

const unavailable = () => Object.assign(new Error("not reachable"), { code: "NATIVE_UNAVAILABLE" });
function clock() { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; }

test("waitForNativeOpen: opens after the database service came up", async () => {
  const c = clock(); const logs = []; let calls = 0;
  const out = await waitForNativeOpen(async () => { calls += 1; if (calls < 6) throw unavailable(); return "open"; }, { maxMs: 300_000, delayMs: 3000, ...c, log: (m) => logs.push(m) });
  assert.equal(out, "open"); assert.equal(calls, 6);
  assert.ok(logs.length >= 1 && /still starting/.test(logs[0]));
});

test("waitForNativeOpen: other errors are not retried", async () => {
  for (const code of ["NATIVE_DATABASE_MISSING", "NATIVE_CLUSTER_MISMATCH", "NATIVE_DURABILITY", undefined]) {
    const c = clock(); let calls = 0;
    await assert.rejects(waitForNativeOpen(async () => { calls += 1; throw Object.assign(new Error("x"), { code }); }, { maxMs: 300_000, ...c }), (e) => e.code === code);
    assert.equal(calls, 1, String(code));
  }
});

test("waitForNativeOpen: gives up at the limit with the original error", async () => {
  const c = clock(); let calls = 0; const err = unavailable();
  await assert.rejects(waitForNativeOpen(async () => { calls += 1; throw err; }, { maxMs: 30_000, delayMs: 3000, ...c }), (e) => e === err);
  assert.ok(calls >= 9 && calls <= 12, `calls ${calls}`);
});

test("waitForNativeOpen: no waiting when the limit is 0 (node test runs)", async () => {
  const c = clock(); let calls = 0;
  await assert.rejects(waitForNativeOpen(async () => { calls += 1; throw unavailable(); }, { maxMs: 0, ...c }));
  assert.equal(calls, 1);
});

test("nativeWaitMs: default 5 minutes, override, 0 under the node test runner", () => {
  assert.equal(NATIVE_WAIT_DEFAULT_MS, 300_000);
  assert.equal(nativeWaitMs({}), 300_000);
  assert.equal(nativeWaitMs({ NODE_TEST_CONTEXT: "child-v8" }), 0);
  assert.equal(nativeWaitMs({ SJMR_NATIVE_WAIT_MS: "45000", NODE_TEST_CONTEXT: "x" }), 45_000);
  assert.equal(nativeWaitMs({ SJMR_NATIVE_WAIT_MS: "-5" }), 300_000);
  assert.equal(nativeWaitMs({ SJMR_NATIVE_WAIT_MS: "abc" }), 300_000);
  assert.equal(nativeWaitMs({ SJMR_NATIVE_WAIT_MS: "999999999" }), 3_600_000);
});

test("parseScQuery reads real sc query text", () => {
  const q = (st, n) => `\nSERVICE_NAME: SJMR-PostgreSQL\n        TYPE               : 10  WIN32_OWN_PROCESS  \n        STATE              : ${n}  ${st}\n                                (STOPPABLE, NOT_PAUSABLE, ACCEPTS_SHUTDOWN)\n        WIN32_EXIT_CODE    : 0  (0x0)\n`;
  assert.equal(parseScQuery(q("RUNNING", 4)), "running");
  assert.equal(parseScQuery(q("START_PENDING", 2)), "start_pending");
  assert.equal(parseScQuery(q("STOPPED", 1)), "stopped");
  assert.equal(parseScQuery(q("STOP_PENDING", 3)), "stop_pending");
  assert.equal(parseScQuery(q("PAUSED", 7)), "other");
  assert.equal(parseScQuery("[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\n\nThe specified service does not exist as an installed service.\n"), "absent");
  assert.equal(parseScQuery(""), "unknown");
  assert.equal(parseScQuery(undefined), "unknown");
});

test("waitDecision: how long and what to say", () => {
  const d = (state, uptimeSec, waitedMs) => waitDecision({ state, uptimeSec, waitedMs });
  // no such service (standard install, other systems): the old two minutes
  assert.equal(d("absent", 30, 119_000).keepWaiting, true);
  assert.equal(d("absent", 30, 121_000).keepWaiting, false);
  assert.equal(d("unknown", 30, 121_000).keepWaiting, false);
  assert.equal(OLD_LIMIT_MS, 120_000);
  // service running or starting: five minutes, plain note
  for (const st of ["running", "start_pending"]) {
    assert.equal(d(st, 900, 200_000).keepWaiting, true);
    assert.equal(d(st, 900, 200_000).note, st === "running" ? "The database is running. Your books are still opening" : "The database service is still starting"); // Fix 848
    assert.equal(d(st, 900, SERVICE_LIMIT_MS + 1).keepWaiting, false);
  }
  // stopped in the first minutes after boot: Windows has not started the delayed service yet
  assert.equal(d("stopped", BOOT_WINDOW_SEC - 1, 250_000).keepWaiting, true);
  assert.match(d("stopped", 60, 100_000).note, /Windows is still starting/);
  assert.equal(d("stopped", 60, SERVICE_LIMIT_MS + 1).keepWaiting, false);
  // stopped long after boot: it is not coming, say so after a minute
  assert.equal(d("stopped", BOOT_WINDOW_SEC + 1, STOPPED_LATE_LIMIT_MS - 1).keepWaiting, true);
  const late = d("stopped", BOOT_WINDOW_SEC + 1, STOPPED_LATE_LIMIT_MS + 1);
  assert.equal(late.keepWaiting, false); assert.equal(late.finalMessage, STOPPED_MESSAGE);
  // the splash says why it waits (not the generic 'large company or slow disk' text)
  assert.equal(d("stopped", BOOT_WINDOW_SEC + 1, 10_000).note, "The database service is stopped");
  assert.match(STOPPED_MESSAGE, /SJMR-PostgreSQL/);
});

test("wiring: books server retries through waitForNativeOpen, the window uses the service rules, both are packed", () => {
  const books = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(books, /import \{ waitForNativeOpen \} from "\.\/native-wait\.mjs"/);
  const open = books.slice(books.indexOf("async function openNativeBooks"), books.indexOf("export function openBooksEngine"));
  assert.match(open, /await waitForNativeOpen\(/);
  assert.match(open, /waitReady/);
  const main = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
  assert.match(main, /native-service-state\.mjs/);
  assert.match(main, /waitDecision\(/);
  assert.match(main, /sc\.exe/);
  assert.match(main, /booksWaitNote \|\| stage\.label/);
  assert.match(main, /booksWaitFinal \|\|/);
  for (const f of ["../scripts/pack-windows.mjs", "../scripts/pack-electron.mjs"]) {
    const t = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(t, /native-wait\.mjs/); assert.match(t, /native-service-state\.mjs/);
  }
});
