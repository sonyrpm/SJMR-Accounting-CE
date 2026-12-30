import assert from "node:assert/strict";
import test from "node:test";
import { nid } from "./ids.ts";
import { keepGoingOnlyIfExists, onceSchema, resetSchemaReady } from "./schema-ready.ts";
import { withTx } from "./app-db.ts";

test("an id is a version-4 uuid without using Math.random", () => {
  const id = nid();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("two database objects do not share schema readiness", async () => {
  resetSchemaReady();
  const a = {};
  const b = {};
  let aRuns = 0;
  let bRuns = 0;
  await onceSchema(a, "round-off", async () => {
    aRuns += 1;
  });
  await onceSchema(a, "round-off", async () => {
    aRuns += 1;
  });
  await onceSchema(b, "round-off", async () => {
    bRuns += 1;
  });
  assert.equal(aRuns, 1);
  assert.equal(bRuns, 1);
});

test("a failed schema step is not remembered", async () => {
  resetSchemaReady();
  const db = {};
  await assert.rejects(onceSchema(db, "tax", async () => {
    throw new Error("permission denied");
  }));
  let runs = 0;
  await onceSchema(db, "tax", async () => {
    runs += 1;
  });
  assert.equal(runs, 1);
  assert.throws(() => keepGoingOnlyIfExists(new Error("permission denied")));
  assert.equal(keepGoingOnlyIfExists(new Error("column already exists")), undefined);
});

test("a failed begin does not leave the next save inside a transaction", async () => {
  const log: string[] = [];
  let calls = 0;
  const sql = {
    query: async (text: string) => {
      calls += 1;
      log.push(text.split(/\s+/)[0] || "");
      if (calls === 1) throw new Error("begin failed");
      return [];
    },
  };
  await assert.rejects(withTx(sql as never, async () => "no"));
  const result = await withTx(sql as never, async () => "saved");
  assert.equal(result, "saved");
  assert.deepEqual(log.slice(1), ["begin", "commit"]);
});
