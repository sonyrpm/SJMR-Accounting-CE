import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DASHBOARD_REFRESH_KEYS, dashboardRefreshNote } from "./dashboard-refresh.ts";

test("dashboard refresh reloads every figure card and says when it finished", () => {
  assert.deepEqual([...DASHBOARD_REFRESH_KEYS], [
    "dashboard",
    "dashboard-stats",
    "dashboard-due",
    "unpaid-sales",
    "unpaid-purchases",
    "dashboard-reminders",
    "dashboard-vat-quarters",
  ]);
  assert.equal(dashboardRefreshNote(false), "Updated");
  assert.equal(dashboardRefreshNote(true), "Some cards could not refresh");
  const page = readFileSync(new URL("../routes/_authed/index.tsx", import.meta.url), "utf8");
  assert.match(page, /DASHBOARD_REFRESH_KEYS\.map/);
  assert.match(page, /Refreshing…/);
  assert.match(page, /motion-safe:animate-spin/);
  assert.match(page, /aria-live="polite"/);
});
