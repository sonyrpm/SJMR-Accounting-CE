// Fix 244: dashboard opening screen (notes, failed steps, no flicker). Pure parts + source pins.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { openingNote, failedWhy } from "./opening-note.ts";

test("openingNote: nothing for 9 s, short note to 29 s, long note after", () => {
  assert.equal(openingNote(0), "");
  assert.equal(openingNote(9), "");
  assert.match(openingNote(12), /a little longer than usual \(12 s\)/);
  assert.match(openingNote(40), /longer than usual \(40 s\).*45 seconds/);
  assert.equal(openingNote(Number.NaN), "");
});

test("failedWhy: plain short text, no line breaks", () => {
  assert.equal(failedWhy(new Error("boom\n  at x")), "boom at x");
  assert.equal(failedWhy("a".repeat(500)).length, 140);
  assert.equal(failedWhy(undefined), "");
});

test("wiring: every pending step says Loading, failed steps say why and can be retried, no flicker on return", () => {
  const opening = fs.readFileSync(new URL("../components/books-opening.tsx", import.meta.url), "utf8");
  assert.match(opening, /Could not load/);
  assert.match(opening, /Try the failed steps again/);
  assert.match(opening, /openingNote\(secs\)/);
  const idx = fs.readFileSync(new URL("../routes/_authed/index.tsx", import.meta.url), "utf8");
  assert.match(idx, /if \(step\.state === "wait"\) step\.state = "run"/);
  assert.doesNotMatch(idx, /step\.state = marked \? "wait" : "run"/);
  assert.match(idx, /booksPreparedInThisWindow \? "done" : "run"/);
  assert.match(idx, /Some figures could not load/);
  assert.match(idx, /query\.isError\) void query\.refetch\(\)/);
});
