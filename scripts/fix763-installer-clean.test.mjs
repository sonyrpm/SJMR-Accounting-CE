import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "desktop", "installer", "sjmr-installer.nsi"), "utf8");

describe("Fix 763: an update clears the old front-end files before copying the new ones", () => {
  const copyAt = src.indexOf('!insertmacro Phase 30 "Copying program files"');
  const planAt = src.indexOf('!include "${PLAN_FILE}"');
  const copy = src.slice(copyAt, planAt);
  it("removes static and functions before the plan copies the new files", () => {
    assert.ok(copyAt > 0 && planAt > copyAt);
    assert.match(copy, /RMDir \/r "\$INSTDIR\\static"/);
    assert.match(copy, /RMDir \/r "\$INSTDIR\\functions"/);
  });
  it("never removes books, safety copies, PostgreSQL files or the install folder itself", () => {
    const removed = [...copy.matchAll(/RMDir \/r "([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(removed.sort(), ["$INSTDIR\\functions", "$INSTDIR\\static"]);
    assert.doesNotMatch(copy, /RMDir \/r "\$INSTDIR(\\(books|pgsql|safety-copies|native))?"/);
  });
  it("nothing in the program writes into static or functions at run time", () => {
    for (const file of ["desktop/run.mjs", "desktop/books-server.mjs", "desktop/branding-store.mjs", "desktop/update-client.mjs"]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      assert.doesNotMatch(text, /(writeFile|appendFile|mkdir|rename|copyFile)\w*Sync?\([^)]*["']static["']/, file);
    }
  });
});
