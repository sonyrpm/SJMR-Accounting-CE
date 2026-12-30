// After an update the first books start can take longer than 25s. The window keeps waiting while its books service runs,
// and logs how the service ended, instead of reporting "The books could not start" and killing a service that was still opening.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const src = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");

test("the window waits past 25s while its books service is still running", () => {
  assert.match(src, /async function waitBooksPort\(spawned\)/);
  assert.match(src, /booksChildExit === null/);
  // open item 53: the limit comes from the service rules (2 minutes without a database service, 5 minutes while it starts)
  assert.match(src, /waitDecision\(/);
  const rules = fs.readFileSync(new URL("./native-service-state.mjs", import.meta.url), "utf8");
  assert.match(rules, /export const OLD_LIMIT_MS = 120_000;/);
  // first wait, the books-missing choice, and the "Restart database service" button (open item 53)
  assert.equal((src.match(/await waitBooksPort\(spawned === true\)/g) || []).length, 3);
  assert.doesNotMatch(src, /await waitPort\(25000\)/);
});

test("how the books service ended is written to books-startup.log", () => {
  assert.match(src, /books service exited code=\$\{code\}/);
  assert.match(src, /books service could not start:/);
});
