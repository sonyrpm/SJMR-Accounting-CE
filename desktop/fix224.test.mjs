// Fix 224: fewer background checkpoints (each one stops the books server answering for 120-900 ms with the real flush).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { CHECKPOINT_TIMING } from "./books-flush.mjs";

const src = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");

test("the timer checkpoint is every 5 minutes and the quiet time after a save is 30 seconds (was 60 s and 5 s)", () => {
  assert.equal(CHECKPOINT_TIMING.everyMs, 300_000);
  assert.equal(CHECKPOINT_TIMING.idleMs, 30_000);
  assert.ok(Object.isFrozen(CHECKPOINT_TIMING));
  assert.match(src, /\}, CHECKPOINT_TIMING\.idleMs\);/);
  assert.match(src, /\}, CHECKPOINT_TIMING\.everyMs\);/);
  assert.doesNotMatch(src, /\}, 60_000\);\s*\n\s*if \(typeof checkpointTimer/);
  assert.doesNotMatch(src, /\}, 5000\);\s*\n\s*if \(typeof idleCheckpoint/);
});

test("a checkpoint still runs where the books must be settled: close, safety copy, restore, clear", () => {
  const close = src.slice(src.indexOf("export async function closeBooks()"), src.indexOf("export function booksAreVirgin"));
  assert.match(close, /await checkpointNow\(\)/);
  const copy = src.slice(src.indexOf("async function makeSafetyCopy"), src.indexOf("async function makeSafetyCopy") + 2500);
  assert.match(copy, /checkpointNow\(\)/);
  assert.ok((src.match(/await checkpointNow\(\)/g) || []).length >= 6);
});

test("saving is not weakened: the flush stays on at every commit and the baseline is unchanged", () => {
  assert.match(src, /createEngine\(\{ \.\.\.engineOptions, dir: chosen, flushOff \}/);
  assert.match(src, /await pg\.baseline\(chosen,/);
});
