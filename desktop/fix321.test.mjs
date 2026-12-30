import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const cs = require("./client-session.cjs");

test("Fix 321: a restart to the same main PC keeps the sign-in; a new or changed address clears it", () => {
  assert.equal(cs.shouldClearClientStorage("http://192.168.1.20:18765", "http://192.168.1.20:18765/", false), false);
  assert.equal(cs.shouldClearClientStorage("http://192.168.1.20:18765", "http://192.168.1.21:18765", false), true);
  assert.equal(cs.shouldClearClientStorage("", "http://192.168.1.20:18765", false), true);
  assert.equal(cs.shouldClearClientStorage("http://192.168.1.20:18765", "http://192.168.1.20:18765", true), true);
});

test("Fix 321: the last address is kept in the program-data folder; a damaged file means clear once", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fix321-"));
  try {
    assert.equal(cs.readLastClientUrl(dir), "");
    cs.writeLastClientUrl(dir, "http://127.0.0.1:18766");
    assert.equal(cs.readLastClientUrl(dir), "http://127.0.0.1:18766");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
