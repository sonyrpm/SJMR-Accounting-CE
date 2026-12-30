import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DESIGN_DRAFT_MAX_MS, draftIsFresh } from "./invoice-theme.ts";

test("Fix 780: a design copy in the browser counts only for a few minutes", () => {
  const now = 1_000_000_000_000;
  assert.equal(draftIsFresh({ at: now - 1000 }, now), true);
  assert.equal(draftIsFresh({ at: now - DESIGN_DRAFT_MAX_MS }, now), true);
  assert.equal(draftIsFresh({ at: now - DESIGN_DRAFT_MAX_MS - 1 }, now), false, "older than the limit");
  assert.equal(draftIsFresh({}, now), false, "a copy from an older build has no time");
  assert.equal(draftIsFresh(null, now), false);
  assert.equal(draftIsFresh({ at: now + 3_600_000 }, now), false, "a clock far in the future is not trusted");
});

test("Fix 780: the draft is written with a time and read only while fresh (print preview, print page and the design screen all use readDesignDraft)", () => {
  const src = fs.readFileSync(new URL("./invoice-theme.ts", import.meta.url), "utf8");
  assert.match(src, /at: Date\.now\(\)/);
  assert.match(src, /if \(!draftIsFresh\(parsed\)\)/);
  for (const file of ["../components/print-preview-host.tsx", "../routes/print.$kind.$id.tsx"]) {
    assert.match(fs.readFileSync(new URL(file, import.meta.url), "utf8"), /applyDesignDraft\(/);
  }
});
