import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { withTx } from "./app-db.ts";
import { createSaveQueue } from "./save-queue.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function books() {
  const db = new PGlite();
  await db.exec("create table notes (id text primary key)");
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return { db, sql };
}

/** Save A writes a row, waits, then fails. Save B writes its row meanwhile and reports success. */
function saves(sql: Sql) {
  const a = () => withTx(sql, async () => {
    await sql.query("insert into notes (id) values ('a')");
    await sleep(60);
    throw new Error("A failed after B started");
  });
  const b = async () => {
    await sleep(15);
    return withTx(sql, async () => {
      await sql.query("insert into notes (id) values ('b')");
      return "b saved";
    });
  };
  return { a, b };
}

test("without the queue, a successful save disappears when the save it overlapped fails (the reported bug)", async () => {
  const { db, sql } = await books();
  const { a, b } = saves(sql);
  const [ra, rb] = await Promise.allSettled([a(), b()]);
  assert.equal(ra.status, "rejected");
  assert.equal(rb.status, "fulfilled", "B reported success");
  assert.deepEqual((await db.query("select id from notes")).rows, [], "but A's rollback erased B too");
});

test("with the queue, B waits for A: A's failure rolls back only A and B's save stays", async () => {
  const { db, sql } = await books();
  const queue = createSaveQueue();
  const { a, b } = saves(sql);
  const [ra, rb] = await Promise.allSettled([queue.enqueue(a), queue.enqueue(b)]);
  assert.equal(ra.status, "rejected");
  assert.equal(rb.status, "fulfilled");
  assert.deepEqual((await db.query("select id from notes order by id")).rows, [{ id: "b" }]);
});

test("saves run strictly one after the other, in the order they were started", async () => {
  const queue = createSaveQueue();
  const log: string[] = [];
  const job = (name: string, ms: number) => queue.enqueue(async () => {
    log.push(`${name} start`);
    await sleep(ms);
    log.push(`${name} end`);
    return name;
  });
  assert.deepEqual(await Promise.all([job("A", 40), job("B", 5), job("C", 5)]), ["A", "B", "C"]);
  assert.deepEqual(log, ["A start", "A end", "B start", "B end", "C start", "C end"]);
});

test("a save inside a running save (marked nested) runs at once and does not wait for its parent", async () => {
  const queue = createSaveQueue();
  const seen: string[] = [];
  const parent = queue.enqueue(async () => {
    seen.push("parent start");
    const child = await queue.nested(() => queue.enqueue(async () => {
      seen.push("child");
      return "child done";
    }));
    seen.push(child);
    return "parent done";
  });
  assert.equal(await parent, "parent done");
  assert.deepEqual(seen, ["parent start", "child", "child done"]);
  // the mark is used up by one call: the next ordinary save queues normally
  const after = await queue.enqueue(async () => "later");
  assert.equal(after, "later");
});

test("a failed save never blocks the next one, and a save that never ends only delays later saves by the limit", async () => {
  const queue = createSaveQueue(80);
  await assert.rejects(() => queue.enqueue(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await queue.enqueue(async () => "next"), "next");
  const never = queue.enqueue(() => new Promise<string>(() => undefined));
  void never;
  const started = Date.now();
  assert.equal(await queue.enqueue(async () => "after the stuck one"), "after the stuck one");
  assert.ok(Date.now() - started >= 70, "it waited for the limit, then went ahead");
});
