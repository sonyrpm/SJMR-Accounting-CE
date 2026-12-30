import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chainCalls } from "./books-native-engine.mjs";

test("writer calls run one at a time, including one that is already executing", async () => {
  const next = chainCalls();
  const order = [];
  const first = next(async () => {
    order.push("first-start");
    await new Promise((r) => setTimeout(r, 30));
    order.push("first-end");
  });
  const second = next(async () => {
    order.push("second");
  });
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first-start", "first-end", "second"]);
});

test("a failed call does not stick the next one", async () => {
  const next = chainCalls();
  await assert.rejects(next(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await next(async () => "ok"), "ok");
});

test("status does not read settings while open schema changes them, and a reader does not wait on a lock", () => {
  const engine = fs.readFileSync(new URL("./books-native-engine.mjs", import.meta.url), "utf8");
  const server = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(engine, /set lock_timeout = '2s'/);
  assert.match(engine, /set idle_in_transaction_session_timeout = '60s'/);
  assert.match(engine, /async confirmFlush\(\) \{\s+const r = \(await run\(/);
  assert.doesNotMatch(engine, /await client\.query\(/);
  assert.match(server, /let schemaBusy = false/);
  assert.match(server, /if \(schemaBusy\) return withCompanyName\(\{ hasCompany: false, preparing: true/);
  assert.match(server, /async function openSchema\(\) \{\s+schemaBusy = true;/);
});
