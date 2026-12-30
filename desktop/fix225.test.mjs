// Fix 225: the books engine runs in its own worker thread. Contract tests run on BOTH engines (worker and the old in-thread one).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngine, enginePaths, ENGINE_STOPPED_TEXT } from "./books-engine-client.mjs";
import { diskStopped, resetFlushState } from "./books-flush.mjs";
import { PROTECTION_DEFAULTS } from "./books-protection.mjs";

const paths = enginePaths(path.resolve("."));
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix225-"));
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

for (const inThread of [false, true]) {
  const label = inThread ? "in-thread" : "worker";

  test(`contract (${label}): types, transactions, errors, big results, dump`, async () => {
    const dir = folder();
    const db = createEngine({ ...paths, dir, flushOff: true }, { inThread });
    try {
      await db.waitReady;
      await db.exec(`create table t (id serial primary key, n numeric(12,2), d date, ts timestamptz, big bigint, b bytea, j jsonb, a int[], u text unique)`);
      await db.query(`insert into t (n, d, ts, big, b, j, a, u) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [
        "123.45",
        "2026-10-28",
        "2026-10-28T10:00:00Z",
        "9007199254740993",
        new Uint8Array([1, 2, 3]),
        JSON.stringify({ k: [1, 2] }),
        "{1,2,3}",
        "one",
      ]);
      const row = (await db.query("select * from t")).rows[0];
      assert.equal(row.n, "123.45");
      assert.equal(row.d instanceof Date ? row.d.toISOString().slice(0, 10) : String(row.d).slice(0, 10), "2026-10-28");
      assert.equal(new Date(row.ts).toISOString(), "2026-10-28T10:00:00.000Z");
      assert.equal(String(row.big), "9007199254740993");
      assert.deepEqual([...row.b], [1, 2, 3]);
      assert.deepEqual(row.j, { k: [1, 2] });
      assert.deepEqual(row.a, [1, 2, 3]);
      // error fields survive: SQLSTATE, detail, constraint
      await assert.rejects(db.query("insert into t (u) values ('one')"), (err) => err.code === "23505" && /already exists/.test(String(err.detail)) && err instanceof Error);
      await assert.rejects(db.query("selec 1"), (err) => err.code === "42601" && err.position !== undefined);
      // transaction commit and rollback
      await db.transaction(async (tx) => {
        await tx.query("insert into t (u) values ('two')");
      });
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query("insert into t (u) values ('three')");
          throw new Error("stop");
        }),
        /stop/,
      );
      const names = (await db.query("select u from t order by id")).rows.map((r) => r.u);
      assert.deepEqual(names, ["one", "two"]);
      // explicit session style (BEGIN ... ROLLBACK through exec), as the HTTP sessions do
      await db.exec("begin");
      await db.query("insert into t (u) values ('four')");
      await db.exec("rollback");
      assert.equal((await db.query("select count(*)::int c from t")).rows[0].c, 2);
      // a big result and a big text
      const big = await db.query("select g, repeat('x', 200) s from generate_series(1, 20000) g");
      assert.equal(big.rows.length, 20000);
      // dump and open again in memory
      const blob = await db.dumpDataDir("gzip");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      assert.ok(bytes.length > 1000);
      const copy = createEngine({ ...paths, memory: true, loadDataDir: new File([bytes], "pgdata.tar.gz", { type: "application/x-gzip" }) }, { inThread });
      try {
        await copy.waitReady;
        assert.equal((await copy.query("select count(*)::int c from t")).rows[0].c, 2);
      } finally {
        await copy.close();
      }
    } finally {
      await db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function maxGap(run) {
  let last = Date.now();
  let worst = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 5);
  try {
    await run();
    // the in-thread engine never gives the timers a turn while it saves: the late timer shows the freeze
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    clearInterval(timer);
  }
  return worst;
}

async function slowSaves(inThread) {
  const dir = folder();
  const keep = { force: process.env.SJMR_TEST_FORCE_FLUSH, delay: process.env.SJMR_TEST_FSYNC_DELAY_MS };
  process.env.SJMR_TEST_FORCE_FLUSH = "1";
  process.env.SJMR_TEST_FSYNC_DELAY_MS = "60";
  const db = createEngine({ ...paths, dir, flushOff: false }, { inThread });
  try {
    await db.waitReady;
    await db.exec("create table s (id int)");
    return await maxGap(async () => {
      for (let i = 0; i < 6; i += 1) await db.query("insert into s values ($1)", [i]);
    });
  } finally {
    await db.close();
    process.env.SJMR_TEST_FORCE_FLUSH = keep.force ?? "";
    if (keep.force === undefined) delete process.env.SJMR_TEST_FORCE_FLUSH;
    if (keep.delay === undefined) delete process.env.SJMR_TEST_FSYNC_DELAY_MS;
    else process.env.SJMR_TEST_FSYNC_DELAY_MS = keep.delay;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a slow disk flush does not stop the main thread (worker) but does in the old in-thread engine", async () => {
  const workerGap = await slowSaves(false);
  const threadGap = await slowSaves(true);
  assert.ok(threadGap >= 55, `the in-thread engine should freeze the timers (${threadGap} ms)`);
  assert.ok(workerGap < 50, `the main thread must keep running while the worker flushes (${workerGap} ms)`);
});

test("a file flush error in the worker stops the saves here too, and the save fails", async () => {
  const dir = folder();
  const keep = { force: process.env.SJMR_TEST_FORCE_FLUSH, after: process.env.SJMR_TEST_FSYNC_FAIL_AFTER };
  process.env.SJMR_TEST_FORCE_FLUSH = "1";
  resetFlushState();
  const db = createEngine({ ...paths, dir, flushOff: false }, { inThread: false });
  try {
    await db.waitReady;
    await db.exec("create table e (id int)");
    assert.equal(diskStopped(), false);
    await db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const dir2 = folder();
  process.env.SJMR_TEST_FSYNC_FAIL_AFTER = "100000";
  const db2 = createEngine({ ...paths, dir: dir2, flushOff: false }, { inThread: false });
  try {
    await db2.waitReady;
    await db2.exec("create table e (id int)");
    await db2.close();
  } catch {
    /* only the next block matters */
  }
  // flushes start failing after the books are open
  process.env.SJMR_TEST_FSYNC_FAIL_AFTER = "0";
  const db3 = createEngine({ ...paths, dir: dir2, flushOff: false }, { inThread: false });
  let failed = false;
  try {
    await db3.waitReady;
    await db3.query("insert into e values (1)");
  } catch {
    failed = true;
  }
  try {
    await db3.close();
  } catch {
    /* the engine is dead after a disk error */
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(failed, true, "a save whose flush failed must not be reported as stored");
  assert.equal(diskStopped(), true, "the main thread must learn that a file flush failed");
  resetFlushState();
  if (keep.force === undefined) delete process.env.SJMR_TEST_FORCE_FLUSH;
  if (keep.after === undefined) delete process.env.SJMR_TEST_FSYNC_FAIL_AFTER;
  fs.rmSync(dir2, { recursive: true, force: true });
});

test("the worker dies in the middle of a save: pending requests fail with a plain message, committed rows stay", async () => {
  const dir = folder();
  const db = createEngine({ ...paths, dir, flushOff: true }, { inThread: false });
  await db.waitReady;
  await db.exec("create table k (id int primary key)");
  await db.query("insert into k values (1)");
  await db.exec("checkpoint");
  const slow = db.query("select pg_sleep(5)");
  const outcome = slow.then(
    () => null,
    (err) => err,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  await db.worker.terminate();
  const err = await outcome;
  assert.equal(err?.code, "ENGINE_STOPPED");
  assert.match(err.message, new RegExp(ENGINE_STOPPED_TEXT.slice(0, 30)));
  await assert.rejects(db.query("select 1"), (e) => e.code === "ENGINE_STOPPED");
  const again = createEngine({ ...paths, dir, flushOff: true }, { inThread: false });
  try {
    await again.waitReady;
    assert.deepEqual((await again.query("select id from k")).rows, [{ id: 1 }]);
  } finally {
    await again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the baseline runs in the worker, reports progress and stops when asked", async () => {
  const dir = folder();
  const files = folder();
  for (let i = 0; i < 400; i += 1) fs.writeFileSync(path.join(files, `f${i}.dat`), "x");
  const keepDelay = process.env.SJMR_TEST_FSYNC_DELAY_MS;
  process.env.SJMR_TEST_FSYNC_DELAY_MS = "3";
  const db = createEngine({ ...paths, dir, flushOff: true }, { inThread: false });
  if (keepDelay === undefined) delete process.env.SJMR_TEST_FSYNC_DELAY_MS;
  else process.env.SJMR_TEST_FSYNC_DELAY_MS = keepDelay;
  try {
    await db.waitReady;
    const seen = [];
    const done = await db.baseline(files, { onProgress: (p) => seen.push(p.done) });
    assert.equal(done.flushed, 400);
    assert.ok(seen.length > 1 && seen.at(-1) === 400);
    let stopNow = false;
    const aborted = await db.baseline(files, {
      shouldAbort: () => stopNow,
      onProgress: (p) => {
        if (p.done >= 40) stopNow = true;
      },
    });
    assert.equal(aborted.aborted, true);
    assert.ok(aborted.flushed < 400);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(files, { recursive: true, force: true });
  }
});

test("wiring: the books server has no direct PGlite left, both packers ship the new files, the old way is a Developer key", () => {
  const server = read("./books-server.mjs");
  assert.doesNotMatch(server, /new PGlite|mountBooks\(|PGliteClass|@electric-sql\/pglite/);
  assert.match(server, /createEngine\(/);
  assert.match(server, /booksInThread === true/);
  for (const file of ["../scripts/pack-windows.mjs", "../scripts/pack-electron.mjs"]) {
    const src = fs.readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(src, /books-worker\.mjs/);
    assert.match(src, /books-engine-client\.mjs/);
  }
  assert.equal(PROTECTION_DEFAULTS.booksInThread, false);
  assert.match(fs.readFileSync(new URL("../src/components/books-protection-card.tsx", import.meta.url), "utf8"), /old way/);
});
