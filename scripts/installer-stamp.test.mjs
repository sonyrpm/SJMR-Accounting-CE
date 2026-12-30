import assert from "node:assert/strict";
import test from "node:test";
import { installerBuildNumber, installerBuiltLabel, installerStamp } from "./installer-stamp.mjs";

test("installer time is Asia/Dubai local time", () => {
  const built = new Date("2026-10-05T06:16:00Z");
  assert.equal(installerStamp(built), "2026-10-05_10-16");
  assert.equal(installerBuiltLabel(built), "2026-10-05 10:16 (Asia/Dubai)");
});

test("Fix 827: setup build number is UTC date and time as plain integers", () => {
  assert.deepEqual(installerBuildNumber(new Date("2026-12-20T02:19:27Z")), { buildDate: 20261220, buildTime: 219 });
  assert.deepEqual(installerBuildNumber(new Date("2026-01-05T00:05:00Z")), { buildDate: 20260105, buildTime: 5 });
  assert.deepEqual(installerBuildNumber(new Date("2026-12-31T23:59:59Z")), { buildDate: 20261231, buildTime: 2359 });
  // Same day, later build = higher number; next day always higher whatever the time.
  const a = installerBuildNumber(new Date("2026-12-20T09:00:00Z"));
  const b = installerBuildNumber(new Date("2026-12-20T13:45:00Z"));
  const c = installerBuildNumber(new Date("2026-12-21T00:01:00Z"));
  assert.ok(a.buildDate === b.buildDate && b.buildTime > a.buildTime);
  assert.ok(c.buildDate > b.buildDate);
});
