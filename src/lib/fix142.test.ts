import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { beforeEach } from "node:test";
import { fileURLToPath } from "node:url";
import { beginOperation, clampFraction, dismissOperation, elapsedText, getOperation, operationLocked, percentText, remainingText, requestStop, resetOperationForTest, runOperation } from "./db-operation.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

beforeEach(() => resetOperationForTest());

test("the lock is on only while the work runs; a question before the work does not lock (Fix 142)", () => {
  const op = beginOperation({ title: "Restoring", steps: ["Safety copy", "Restoring"] });
  assert.equal(getOperation().phase, "pending");
  assert.equal(operationLocked(), false);
  op.start();
  assert.equal(operationLocked(), true);
  assert.equal(getOperation().step, "Safety copy");
  op.step(1, "Invoices");
  assert.equal(getOperation().stepIndex, 1);
  op.progress(0.4, "400 of 1,000");
  assert.equal(getOperation().fraction, 0.4);
  op.step(1); // a new step with no countable parts goes back to stripes
  assert.equal(getOperation().fraction, null);
  op.done("All restored");
  assert.equal(operationLocked(), false);
  assert.equal(getOperation().phase, "done");
  assert.equal(getOperation().fraction, 1);
  dismissOperation();
  assert.equal(getOperation().phase, "idle");
});

test("only one operation at a time; a result bar must be closed or a new one can begin after it (Fix 142)", () => {
  const op = beginOperation({ title: "A" });
  op.start();
  assert.throws(() => beginOperation({ title: "B" }), /Another database operation is running/);
  op.fail("Disk full", false);
  assert.equal(getOperation().phase, "failed");
  assert.equal(getOperation().booksChanged, false);
  assert.equal(operationLocked(), false);
  const next = beginOperation({ title: "B" });
  next.abandon();
  assert.equal(getOperation().phase, "idle");
});

test("runOperation: done, cancelled (false), failed before the work, failed during the work (Fix 142)", async () => {
  assert.equal(await runOperation({ title: "T", startNow: true }, async () => "ok"), "ok");
  assert.equal(getOperation().phase, "done");
  dismissOperation();

  assert.equal(await runOperation({ title: "T", startNow: true }, async () => false), false);
  assert.equal(getOperation().phase, "idle");

  // a PIN refused before start(): no bar, the page shows its own error
  await assert.rejects(runOperation({ title: "T" }, async () => { throw new Error("Wrong PIN"); }), /Wrong PIN/);
  assert.equal(getOperation().phase, "idle");

  // the work itself fails: the bar says so and the window is free
  await assert.rejects(runOperation({ title: "Clear", startNow: true }, async () => { throw new Error("Backup failed"); }), /Backup failed/);
  assert.equal(getOperation().phase, "failed");
  assert.equal(getOperation().message, "Backup failed");
  assert.equal(operationLocked(), false);
  dismissOperation();

  // work that never calls start(): the question was cancelled, no bar
  assert.equal(await runOperation({ title: "T" }, async () => undefined), undefined);
  assert.equal(getOperation().phase, "idle");
});

test("Stop after this batch exists only for work that asks for it and ends as a stopped result (Fix 142)", () => {
  const fixed = beginOperation({ title: "Restore" });
  fixed.start();
  requestStop();
  assert.equal(fixed.stopRequested(), false);
  fixed.done();

  const op = beginOperation({ title: "Posting", cancellable: true });
  op.start();
  op.progress(0.3);
  requestStop();
  assert.equal(op.stopRequested(), true);
  op.done("Stopped by you");
  assert.equal(getOperation().stopRequested, true);
  assert.equal(getOperation().fraction, 0.3); // a stopped job does not say 100%
});

test("text helpers", () => {
  assert.equal(clampFraction(2), 1);
  assert.equal(clampFraction(-1), 0);
  assert.equal(clampFraction(NaN), null);
  assert.equal(percentText(0.476), "47%");
  assert.equal(percentText(null), "");
  assert.equal(elapsedText(65_000), "01:05");
  assert.equal(remainingText(0.5, 40_000), "00:40");
  assert.equal(remainingText(null, 40_000), "");
  assert.equal(remainingText(0.01, 40_000), "");
});

test("Minimize SJMR: the bar has the button, the desktop program minimizes every window and restores them with the main one (Fix 143)", () => {
  const bar = read("src/components/operation-bar.tsx");
  assert.match(bar, /Minimize SJMR/);
  assert.match(bar, /minimizeAll/);
  assert.match(read("desktop/preload.cjs"), /minimizeAll: \(\) => invoke\("sjmr-minimize-all"/);
  const main = read("desktop/electron-main.cjs");
  assert.match(main, /ipcMain\.handle\("sjmr-minimize-all"/);
  assert.match(main, /mainWindow\.on\("restore", restoreMinimizedWithMain\)/);
});
