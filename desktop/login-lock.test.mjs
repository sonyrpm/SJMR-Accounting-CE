import assert from "node:assert/strict";
import test from "node:test";
import { clearLoginLock, loginLockMessage, recordLoginFailure, resetLoginLocks } from "./books-server.mjs";

test("one source cannot pause a real user for everybody", () => {
  resetLoginLocks();
  const t = 1_000_000;
  for (let i = 0; i < 5; i++) recordLoginFailure("ada", t + i, "10.0.0.9");
  assert.match(loginLockMessage("ada", t + 10, "10.0.0.9"), /paused/i);
  assert.equal(loginLockMessage("ada", t + 10, "10.0.0.5"), "");
});

test("one source trying many users is paused", () => {
  resetLoginLocks();
  const t = 2_000_000;
  for (let i = 0; i < 25; i++) recordLoginFailure(`user${i}`, t + i, "10.0.0.9");
  assert.match(loginLockMessage("someone-new", t + 100, "10.0.0.9"), /paused/i);
  assert.equal(loginLockMessage("someone-new", t + 100, "10.0.0.5"), "");
});

test("many sources against one user are still paused", () => {
  resetLoginLocks();
  const t = 3_000_000;
  for (let i = 0; i < 40; i++) recordLoginFailure("ada", t + i, `10.0.1.${i}`);
  assert.match(loginLockMessage("ada", t + 100, "10.0.2.2"), /paused/i);
});

test("pause ends after ten minutes and a good sign-in clears the source count", () => {
  resetLoginLocks();
  const t = 4_000_000;
  for (let i = 0; i < 5; i++) recordLoginFailure("ada", t + i, "10.0.0.9");
  assert.equal(loginLockMessage("ada", t + 11 * 60 * 1000, "10.0.0.9"), "");
  for (let i = 0; i < 4; i++) recordLoginFailure("bob", t + i, "10.0.0.9");
  clearLoginLock("bob", "10.0.0.9");
  recordLoginFailure("bob", t + 10, "10.0.0.9");
  assert.equal(loginLockMessage("bob", t + 11, "10.0.0.9"), "");
});

test("both sign-in callers pass the client address", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const calls = src.match(/loginStaff\(body\.username, body\.password, clientIp\(req\)\)/g) || [];
  assert.equal(calls.length, 2);
});
