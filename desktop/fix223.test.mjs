// Fix 223: the node test runner's temp books skip the disk flush; real books never do.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baselineFilesAsync, noteBaselineAttempt, preparingAnswer, testRunSkipsFlush } from "./books-flush.mjs";

const tmp = os.tmpdir();
const inTmp = path.join(tmp, "sjmr-x", "pgdata");

test("a temp folder inside the node test runner skips the flush", () => {
  assert.equal(testRunSkipsFlush(inTmp, { NODE_TEST_CONTEXT: "child-v8" }), true);
});

test("real books never skip: not the test runner, a folder outside temp, the temp folder itself, a look-alike folder", () => {
  assert.equal(testRunSkipsFlush(inTmp, {}), false);
  assert.equal(testRunSkipsFlush(path.join(path.parse(tmp).root, "SJMR", "books", "pgdata"), { NODE_TEST_CONTEXT: "child-v8" }), false);
  assert.equal(testRunSkipsFlush(tmp, { NODE_TEST_CONTEXT: "child-v8" }), false);
  assert.equal(testRunSkipsFlush(`${tmp}-other${path.sep}pgdata`, { NODE_TEST_CONTEXT: "child-v8" }), false);
  assert.equal(testRunSkipsFlush("", { NODE_TEST_CONTEXT: "child-v8" }), false);
});

test("SJMR_TEST_FORCE_FLUSH=1 keeps the flush on inside a test", () => {
  assert.equal(testRunSkipsFlush(inTmp, { NODE_TEST_CONTEXT: "child-v8", SJMR_TEST_FORCE_FLUSH: "1" }), false);
});

test("the books server uses it for the open books and for the restored folder, and a saved flushOff still shows UNSAFE", () => {
  const src = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(src, /testRunSkipsFlush\(chosen\)/);
  assert.match(src, /testRunSkipsFlush\(work\)/);
  assert.match(src, /flush=OFF \(node test run in a temp folder\)/);
  assert.match(src, /flush=OFF \(UNSAFE: power cut may damage books\)/);
  assert.match(src, /const savedFlushOff = readProtection\(root\)\.config\.flushOff === true;/);
  assert.match(src, /function adoptLegacyBooksIfEmpty[\s\S]{0,220}NODE_TEST_CONTEXT/, "a node test must not copy the installed books");
});

function makeFiles(n) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix223-"));
  for (let i = 0; i < n; i += 1) fs.writeFileSync(path.join(dir, `f${i}.dat`), "x");
  return dir;
}
function spin(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* a slow disk flush */ }
}
async function maxGapWhile(run) {
  let last = Date.now();
  let max = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    max = Math.max(max, now - last);
    last = now;
  }, 10);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    clearInterval(timer);
  }
  return max;
}

test("baseline in small steps: the event loop keeps turning while 600 files are flushed (the one-loop version froze it)", async () => {
  const dir = makeFiles(600);
  try {
    const sliced = await maxGapWhile(() => baselineFilesAsync(dir, { sliceMs: 25, flushFile: () => spin(5) }));
    assert.ok(sliced < 150, `the loop stopped answering for ${sliced} ms`);
    const oneLoop = await maxGapWhile(() => baselineFilesAsync(dir, { sliceMs: 1e12, flushFile: () => spin(5) }));
    assert.ok(oneLoop > 1500, `the old single loop should block for seconds, it blocked ${oneLoop} ms`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("while the baseline runs, books requests answer 503 books-preparing with the counts; the status route and static pages still answer", () => {
  const state = { active: true, done: 120, total: 970, abort: false };
  for (const route of ["/__desktop/sql", "/__desktop/fn", "/__desktop/fn-big", "/__desktop/actor", "/__desktop/import-books", "/__desktop/companies/open"]) {
    const answer = preparingAnswer(route, "POST", state);
    assert.equal(answer.status, 503, route);
    assert.equal(answer.body.error, "books-preparing");
    assert.equal(answer.retryAfter, 5);
    assert.equal(answer.body.done, 120);
    assert.match(answer.body.message, /120 of 970/);
  }
  assert.equal(preparingAnswer("/__desktop/books-status", "GET", state), null);
  assert.equal(preparingAnswer("/login", "GET", state), null);
  assert.equal(preparingAnswer("/__desktop/sql", "POST", { active: false, done: 0, total: 0 }), null);
  assert.equal(preparingAnswer("/__desktop/sql", "POST", null), null);
});

test("an abort stops the baseline before the end and reports it (no marker is written by the loop)", async () => {
  const dir = makeFiles(50);
  try {
    let n = 0;
    const result = await baselineFilesAsync(dir, { flushFile: () => { n += 1; }, shouldAbort: () => n >= 10 });
    assert.equal(result.aborted, true);
    assert.equal(result.flushed, 10);
    assert.equal(fs.existsSync(`${dir}.flush-baseline.json`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a busy file is skipped and named; progress is reported in tenths and ends at the total", async () => {
  const dir = makeFiles(40);
  try {
    const seen = [];
    const result = await baselineFilesAsync(dir, {
      flushFile: (() => { let i = 0; return () => { i += 1; if (i === 3) { const e = new Error("busy"); e.code = "EBUSY"; throw e; } }; })(),
      onProgress: (p) => seen.push(p.done),
    });
    assert.equal(result.skipped, 1);
    assert.equal(result.flushed, 39);
    assert.equal(result.skippedNames.length, 1);
    assert.equal(seen[seen.length - 1], 40);
    assert.ok(seen.length <= 12, "about one report per tenth");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the same busy files three times in a row give a partial marker instead of an endless repeat; other files start the count again", () => {
  const dir = makeFiles(1);
  try {
    assert.deepEqual(noteBaselineAttempt(dir, ["a.dat"]), { count: 1, partial: false });
    assert.deepEqual(noteBaselineAttempt(dir, ["a.dat"]), { count: 2, partial: false });
    assert.deepEqual(noteBaselineAttempt(dir, ["a.dat"]), { count: 3, partial: true });
    assert.deepEqual(noteBaselineAttempt(dir, ["b.dat"]), { count: 1, partial: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${dir}.flush-baseline-attempts.json`, { force: true });
  }
});

test("the books server runs the baseline in steps, gates requests while it runs, stops it on close, and the card says so", () => {
  const src = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(src, /await pg\.baseline\(chosen,/);
  assert.match(src, /await baselineFilesAsync\(work\)/);
  assert.match(src, /preparingAnswer\(url\.pathname, method, preparing\)/);
  assert.match(src, /preparing\.abort = true;/);
  assert.match(src, /if \(preparing\.active\) return \{ hasCompany: false, preparing: true/);
  assert.doesNotMatch(src, /= baselineFiles\(/);
  const card = fs.readFileSync(new URL("../src/components/books-protection-card.tsx", import.meta.url), "utf8");
  assert.match(card, /Preparing books for safe saving/);
});
