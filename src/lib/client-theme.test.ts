import test from "node:test";
import assert from "node:assert/strict";
import { clientDarkWanted } from "./client-theme.ts";

test("dark mode is only for the Android client, and only when the switch is on", () => {
  assert.equal(clientDarkWanted("Phone SJMRAndroid/1.1.53", "1"), true);
  assert.equal(clientDarkWanted("Phone SJMRAndroid/1.1.53", null), false);
  assert.equal(clientDarkWanted("Mozilla/5.0 Office", "1"), false);
});
