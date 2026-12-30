import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

// Fix 466: switches save themselves. Fix 927: everything else too (the engine: fix927.test.ts; the real pages: scripts/fix927-settings-browser.test.mjs).
const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const page = read("../routes/_authed/settings.tsx");

test("Fix 466 / 927: only what changed is saved, with the values the screen showed", () => {
  assert.match(page, /settingsSavePayload\(keys, values, \{ cohAllowed: false \}/);
  assert.match(page, /saveSettings\(\{ data: \{ \.\.\.data, _base: \{ \.\.\.settingsSaveBase\(saver\.kept, data\), \.\.\.base \} \} \}\)/);
});

test("Fix 927: no settings page has a general Save button; keys, a tax setup and the company dashboard keep their own", () => {
  const buttons = (p: string) => [...read(p).matchAll(/<Button[^>]*(?:>|=> [^>]*>)[^<]*?(Save[^<"]*)/g)].map((m) => m[1].trim());
  for (const file of ["../routes/_authed/settings.tsx", "../components/round-off-panel.tsx", "../components/adjust-defaults-card.tsx", "../components/report-design-settings.tsx", "../components/general-print-card.tsx"])
    assert.deepEqual(buttons(file).filter((text) => text !== "Save this look"), [], file);
  assert.match(read("../routes/_authed/dashboard-settings.tsx"), />Save company default</);
});
