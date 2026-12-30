import assert from "node:assert/strict";
import test from "node:test";
import { ATTEMPT_WINDOW_MS, FAIL_LIMIT, LOCK_MS, emptyAttempt, noteAttempt } from "./attempt-lock.ts";

test("attempts 1 to 4 do not lock and the fifth locks without growing", () => {
  const start = 1_700_000_000_000;
  let state = noteAttempt(emptyAttempt(), start);
  assert.equal(state.n, 1);
  assert.equal(state.locked, false);
  for (let i = 2; i <= 4; i += 1) {
    state = noteAttempt(state, start + i * 1000);
    assert.equal(state.n, i);
    assert.equal(state.locked, false);
    assert.equal(state.until, 0);
  }
  state = noteAttempt(state, start + 5000);
  assert.equal(state.n, FAIL_LIMIT);
  assert.equal(state.locked, true);
  assert.equal(state.until, start + 5000 + LOCK_MS);
  const blocked = noteAttempt(state, start + 6000);
  assert.equal(blocked.n, FAIL_LIMIT);
  assert.equal(blocked.until, state.until);
});

test("the attempt window and the lock both reset the count", () => {
  const start = 1_700_000_000_000;
  let state = noteAttempt(emptyAttempt(), start);
  state = noteAttempt(state, start + ATTEMPT_WINDOW_MS + 1);
  assert.equal(state.n, 1);
  assert.equal(state.locked, false);
  for (let i = 0; i < 5; i += 1) state = noteAttempt(state, start + 1000 + i);
  assert.equal(state.locked, true);
  const after = noteAttempt(state, state.until + 1);
  assert.equal(after.n, 1);
  assert.equal(after.locked, false);
});
