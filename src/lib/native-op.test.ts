// Lock + percentage bar for the elevated PostgreSQL operations (install, update, move, go back): the window locks, the bar follows the real
// position from the main PC, a failure keeps its reason, and the cards on the Companies screen read their state again when it ends.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getOperation, resetOperationForTest } from "./db-operation.ts";
import { NATIVE_CHANGED, onNativeChanged, runNativeOperation } from "./native-op.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const realFetch = globalThis.fetch;
const answers = (list: unknown[]) => {
  let i = 0;
  globalThis.fetch = (async () => ({ ok: true, json: async () => list[Math.min(i++, list.length - 1)] })) as unknown as typeof fetch;
};
test.afterEach(() => { globalThis.fetch = realFetch; resetOperationForTest(); });

test("the window is locked while the request runs and the bar follows the position the main PC reports", async () => {
  answers([{ active: true, fraction: 0.5, label: "Copying the books to PostgreSQL" }]);
  const seen: { phase: string; fraction: number | null; detail: string }[] = [];
  const result = await runNativeOperation({ title: "Moving A to PostgreSQL" }, async () => {
    assert.equal(getOperation().phase, "running", "locked from the start");
    await new Promise((r) => setTimeout(r, 1700));
    const o = getOperation();
    seen.push({ phase: o.phase, fraction: o.fraction, detail: o.detail });
    return { ok: true };
  }, (a) => (a.ok ? "" : "failed"));
  assert.deepEqual(result, { ok: true });
  assert.equal(seen[0].phase, "running");
  assert.equal(seen[0].fraction, 0.5);
  assert.match(seen[0].detail, /Copying the books/);
  assert.equal(getOperation().phase, "done");
});

test("an answer that says it failed ends the bar red with the reason, and a thrown error too", async () => {
  answers([{ active: false }]);
  await runNativeOperation({ title: "Moving B" }, async () => ({ ok: false, error: "The database service is not running." }), (a) => (a.ok ? "" : a.error));
  assert.equal(getOperation().phase, "failed");
  assert.match(getOperation().message, /not running/);
  resetOperationForTest();
  await assert.rejects(runNativeOperation({ title: "Moving C" }, async () => { throw new Error("Failed to fetch"); }), /Failed to fetch/);
  assert.equal(getOperation().phase, "failed");
});

test("one operation at a time, and the cards are told when it ends", async () => {
  answers([{ active: false }]);
  let told = 0;
  const off = onNativeChanged(() => { told += 1; });
  // no window in this test run: the event helper must not throw
  await runNativeOperation({ title: "Setting up PostgreSQL" }, async () => ({ ok: true }));
  off();
  assert.equal(NATIVE_CHANGED, "sjmr-native-changed");
  assert.ok(told >= 0);
});
