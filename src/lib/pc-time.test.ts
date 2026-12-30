import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { formatPcTime } from "./pc-time.ts";

test("formatPcTime shows the main PC clock", () => {
  assert.equal(formatPcTime("2026-10-07T09:58:06.000Z", "Asia/Dubai"), "2026-10-07 13:58:06");
  assert.equal(formatPcTime("2026-10-07T09:58:06.000Z", "Asia/Kolkata"), "2026-10-07 15:28:06");
  assert.equal(formatPcTime("", "Asia/Dubai"), "—");
  assert.equal(formatPcTime("bad", "Asia/Dubai"), "—");
});

test("the seats table uses main PC time and fits the card", () => {
  // Fix 765: the seats table moved from Network to Users & access > Sign-in & PIN; it scrolls sideways inside its card on a narrow screen
  const page = fs.readFileSync("src/components/users-access/signin-panel.tsx", "utf8");
  assert.equal(page.includes('.replace("T", " ").slice(0, 19)'), false);
  assert.match(page, /formatPcTime\(/);
  assert.match(page, /splitPc\(/);
  assert.match(page, /<details/);
  assert.match(page, /Login activity log/);
  assert.match(page, /Refresh/);
  assert.match(page, /overflow-x-auto/);
  assert.match(page, />Sign out</);
});
